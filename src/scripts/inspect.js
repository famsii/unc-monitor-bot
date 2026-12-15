import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { launchPersistentBrowser, ensureAuthenticated } from '../browser.js';

async function getJson(context, urlPath) {
  const fullUrl = new URL(urlPath, config.baseUrl).href;
  const res = await context.request.get(fullUrl, { failOnStatusCode: false, timeout: 30_000 });
  const text = await res.text();
  try {
    return { status: res.status(), ok: res.ok(), json: JSON.parse(text) };
  } catch {
    return { status: res.status(), ok: false, raw: text.slice(0, 1000) };
  }
}

async function main() {
  fs.mkdirSync(config.debugDir, { recursive: true });
  const context = await launchPersistentBrowser({ headless: true });
  const page = context.pages()[0] || (await context.newPage());

  try {
    await ensureAuthenticated(page);

    const cursosRes = await getJson(context, '/Estudiante/CursosEstudiantePeriodo');
    const pendientesRes = await getJson(context, '/Estudiante/TareasPendientes');

    const cursos = cursosRes.json?.curso || [];
    logger.info(`Cursos activos vía JSON: ${cursos.length}`);
    logger.info(`Tareas pendientes popup vía JSON: ${pendientesRes.json?.ListaTareas?.length ?? 0}`);

    const sample = {
      cursos,
      tareasPendientes: pendientesRes.json?.ListaTareas || [],
      recursosEjemplos: [],
      actividadesEjemplos: [],
    };

    for (const c of cursos) {
      const sesRes = await getJson(context, `/Estudiante/NotasCursosEstudiante?codigo=${encodeURIComponent(c.Codigo)}`);
      const unidades = sesRes.json?.ListadoUnidadesSesion || [];
      logger.info(`Curso: ${c.Denominacion} (${c.IdCurso}) -> ${unidades.length} unidad(es)`);

      for (const u of unidades) {
        for (const sem of u.ListadoSemanas || []) {
          // Recursos de cada semana
          const recRes = await getJson(
            context,
            `/Estudiante/RecursosCurso?id=${encodeURIComponent(c.Codigo)}&unid=${encodeURIComponent(u.Codigo)}&sem=${encodeURIComponent(sem.Codigo)}`,
          );
          const teoria = recRes.json?.ListaContenidosTeoria || [];
          const practica = recRes.json?.ListaContenidosPractica || [];
          if (teoria.length > 0 || practica.length > 0) {
            logger.info(`  [Recursos] ${c.Denominacion} / ${sem.Denominacion}: Teoría=${teoria.length}, Práctica=${practica.length}`);
            sample.recursosEjemplos.push({
              curso: c.Denominacion,
              unidad: u.Denominacion,
              semana: sem.Denominacion,
              teoria,
              practica,
            });
          }

          // Actividades de cada sesión que tenga ListaContenidosTotal > 0
          for (const asis of sem.ListadoAsistencias || []) {
            if ((asis.ListaContenidosTotal || 0) > 0) {
              const actRes = await getJson(
                context,
                `/Estudiante/ActividadesTrabajosCurso?id=${encodeURIComponent(c.Codigo)}&codigoses=${encodeURIComponent(asis.CodigoSesionEncriptado)}&unid=${encodeURIComponent(u.Codigo)}&sem=${encodeURIComponent(sem.Codigo)}`,
              );
              const tareas = actRes.json?.ListaContenidos || [];
              const foros = actRes.json?.ListaContenidosDirecto || [];
              logger.info(`  [Actividades] ${c.Denominacion} / ${sem.Denominacion} (${asis.TipoSesion} ${asis.FechaSesion}): Tareas=${tareas.length}, Foros=${foros.length}`);
              sample.actividadesEjemplos.push({
                curso: c.Denominacion,
                unidad: u.Denominacion,
                semana: sem.Denominacion,
                sesion: `${asis.TipoSesion} ${asis.FechaSesion}`,
                tareas,
                foros,
              });
            }
          }
        }
      }
    }

    const outPath = path.join(config.debugDir, 'api_sample.json');
    fs.writeFileSync(outPath, JSON.stringify(sample, null, 2), 'utf8');
    logger.ok(`Dump JSON completo guardado en: ${outPath}`);
  } finally {
    await context.close();
  }
}

main().catch((err) => {
  logger.error('Error en inspect API', err);
  process.exit(1);
});
