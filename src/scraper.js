import { config } from './config.js';
import { logger } from './logger.js';
import { isProbablyExternalLink } from './files.js';

const ESTUDIANTE_BASE_URL = `${config.baseUrl}/Estudiante/`;

function cleanText(value) {
  return String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/**
 * Extrae todos los href de un fragmento HTML1 devuelto por AcademicoMax UNC
 * y los resuelve correctamente respecto a /Estudiante/.
 */
function extractLinksFromHtml1(html) {
  if (!html) return [];
  const links = [];
  const regex = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;

  while ((match = regex.exec(html)) !== null) {
    const rawHref = decodeHtmlEntities(match[1]).trim();
    const label = cleanText(match[2].replace(/<[^>]+>/g, ' '));
    if (!rawHref || rawHref === '#' || /^javascript:/i.test(rawHref)) continue;

    let resolvedUrl = '';
    // Detectar correos sin mailto: (ej. "comunicaciones@ceplan.gob.pe")
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawHref)) {
      resolvedUrl = `mailto:${rawHref}`;
    } else if (/^https?:\/\//i.test(rawHref) || /^mailto:/i.test(rawHref)) {
      resolvedUrl = rawHref;
    } else if (/^www\./i.test(rawHref)) {
      resolvedUrl = `https://${rawHref}`;
    } else {
      try {
        // Las rutas relativas como "ObtenerArchivoRecurso?codigo=..." pertenecen a /Estudiante/
        resolvedUrl = new URL(rawHref, ESTUDIANTE_BASE_URL).href;
      } catch {
        continue;
      }
    }

    links.push({ url: resolvedUrl, label });
  }

  return links;
}

function isLoginOrExpiredUrl(urlStr) {
  if (!urlStr) return false;
  if (/\/Acceso\/(AccesoInvalido|Login)/i.test(urlStr) || /accounts\.google\.com/i.test(urlStr)) {
    return true;
  }
  try {
    const parsed = new URL(urlStr);
    if (parsed.origin === config.baseUrl && (parsed.pathname === '/' || parsed.pathname === '')) {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

async function fetchPortalJson(context, relativePath) {
  const fullUrl = new URL(relativePath, config.baseUrl).href;
  const response = await context.request.get(fullUrl, {
    failOnStatusCode: false,
    timeout: 45_000,
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
      Accept: 'application/json, text/javascript, */*; q=0.01',
    },
  });

  const status = response.status();
  const finalUrl = typeof response.url === 'function' ? response.url() : '';
  if (status === 401 || status === 403 || isLoginOrExpiredUrl(finalUrl)) {
    throw new Error('SESSION_EXPIRED');
  }

  const text = await response.text();
  if (/Acceso\s*Invalido|Posiblemente\s*Su\s*Sesi[oó]n\s*Ha\s*Caducado|Usar\s*Correo\s*UNC|Acceder\s*Con\s*Su\s*Cuenta/i.test(text)) {
    throw new Error('SESSION_EXPIRED');
  }

  if (!response.ok()) {
    throw new Error(`Error HTTP ${status} en ${relativePath}`);
  }

  // En endpoints JSON del portal, recibir HTML (<!DOCTYPE / <html) indica redirección a login/sesión expirada
  if (/^\s*</.test(text)) {
    throw new Error('SESSION_EXPIRED');
  }

  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`Respuesta no JSON en ${relativePath}: ${err.message}`);
  }
}

function buildResourceTitle(item, fallbackBase) {
  const denom = cleanText(item.Denominacion);
  const desc = cleanText(item.Descripcion);

  // Si la denominación es muy genérica (ej. "SEMANA 02") y hay descripción corta, la enriquecemos
  if (denom && /^semana\s*\d+$/i.test(denom) && desc) {
    const firstLine = desc.split('\n')[0].trim().slice(0, 70);
    if (firstLine) return `${denom} - ${firstLine}`;
  }
  return denom || desc.slice(0, 70) || fallbackBase;
}

function buildTaskDetails(item, { unidad, semana, sesionLabel, guideUrls }) {
  const parts = [];
  const desc = cleanText(item.Descripcion);
  if (desc) parts.push(desc);

  const meta = [];
  if (item.TipoTareaActividad) meta.push(`Tipo: ${item.TipoTareaActividad}`);
  if (item.Tipo) meta.push(`Modalidad: ${item.Tipo}`);
  if (item.Usuario) meta.push(`Docente: ${item.Usuario}`);
  if (item.FechaInicioFormat) meta.push(`Apertura: ${item.FechaInicioFormat}`);
  if (item.ElementoActividad) meta.push(`Entrega esperada: ${item.ElementoActividad}`);
  if (item.Calificado !== undefined && item.Calificado !== null) {
    meta.push(`Calificado: ${item.Calificado ? 'Sí' : 'No'}`);
  }
  if (item.Estado !== undefined) {
    meta.push(`Estado: ${item.Estado === 1 ? 'Abierto' : 'Cerrado'}`);
  }
  if (unidad || semana || sesionLabel) {
    meta.push(`Ubicación: ${[unidad, semana, sesionLabel].filter(Boolean).join(' / ')}`);
  }

  if (meta.length > 0) {
    parts.push(meta.join('\n'));
  }

  if (guideUrls.length > 0) {
    parts.push(`Archivo guía adjunto: ${guideUrls.join('\n')}`);
  }

  return parts.join('\n\n');
}

/**
 * Escanea todos los cursos activos del estudiante usando los endpoints JSON reales de AcademicoMax UNC:
 * - /Estudiante/CursosEstudiantePeriodo
 * - /Estudiante/NotasCursosEstudiante?codigo=...
 * - /Estudiante/RecursosCurso?id=...&unid=...&sem=...
 * - /Estudiante/ActividadesTrabajosCurso?id=...&codigoses=...&unid=...&sem=...
 * - /Curso/DatosCursoCabecera?codigo=... (Syllabus y Guía de Aprendizaje)
 */
export async function scrapePortal(page) {
  const context = page.context();

  const cursosData = await fetchPortalJson(context, '/Estudiante/CursosEstudiantePeriodo');
  const courses = Array.isArray(cursosData?.curso) ? cursosData.curso : [];
  logger.info(`Cursos activos detectados: ${courses.length}`);

  const allTasks = [];
  const allMaterials = [];
  const seenTaskIds = new Set();
  const seenMaterialIds = new Set();

  for (let i = 0; i < courses.length; i += 1) {
    const course = courses[i];
    const courseName = cleanText(course.Denominacion) || `Curso_${course.Codigo}`;
    const courseCode = cleanText(course.IdCurso);
    const courseLabel = courseCode ? `${courseName} (${courseCode})` : courseName;

    logger.info(`[${i + 1}/${courses.length}] Revisando curso: ${courseLabel}`);

    let courseTasksCount = 0;
    let courseMaterialsCount = 0;

    // 1) Syllabus y Guía de Aprendizaje en DatosCursoCabecera
    try {
      const datosCurso = await fetchPortalJson(
        context,
        `/Curso/DatosCursoCabecera?codigo=${encodeURIComponent(course.Codigo)}`,
      );
      if (datosCurso?.EstadoArchivo === true) {
        const id = `syllabus_${course.Codigo}`;
        if (!seenMaterialIds.has(id)) {
          seenMaterialIds.add(id);
          allMaterials.push({
            id,
            course: courseName,
            courseCode,
            session: '00_Syllabus_y_Guia',
            title: `Syllabus - ${courseName}`,
            fileName: `Syllabus_${courseCode || courseName}.pdf`,
            elementoHint: 'PDF',
            url: `${config.baseUrl}/Curso/ObtenerSyllabuCurso?codigo=${encodeURIComponent(course.Codigo)}`,
            isLink: false,
          });
          courseMaterialsCount += 1;
        }
      }
      if (datosCurso?.EstadoArchivoGuiaAprendizaje === true) {
        const id = `guia_aprendizaje_${course.Codigo}`;
        if (!seenMaterialIds.has(id)) {
          seenMaterialIds.add(id);
          allMaterials.push({
            id,
            course: courseName,
            courseCode,
            session: '00_Syllabus_y_Guia',
            title: `Guia_Aprendizaje - ${courseName}`,
            fileName: `Guia_Aprendizaje_${courseCode || courseName}.pdf`,
            elementoHint: 'PDF',
            url: `${config.baseUrl}/Curso/ObtenerGuiaAprendizajeCurso?codigo=${encodeURIComponent(course.Codigo)}`,
            isLink: false,
          });
          courseMaterialsCount += 1;
        }
      }
    } catch (err) {
      if (err.message === 'SESSION_EXPIRED') throw err;
      logger.debug(`No se pudo consultar Syllabus/Guía de ${courseLabel}`, err);
    }

    // 2) Unidades, Semanas y Sesiones del curso
    const sesionesData = await fetchPortalJson(
      context,
      `/Estudiante/NotasCursosEstudiante?codigo=${encodeURIComponent(course.Codigo)}`,
    );
    const unidades = Array.isArray(sesionesData?.ListadoUnidadesSesion)
      ? sesionesData.ListadoUnidadesSesion
      : [];

    for (const unidad of unidades) {
      const unidadName = cleanText(unidad.Denominacion);
      const semanas = Array.isArray(unidad.ListadoSemanas) ? unidad.ListadoSemanas : [];

      for (const sem of semanas) {
        const semanaName = cleanText(sem.Denominacion) || `Semana_${sem.Codigo}`;

        // 2a) Recursos publicados en la semana (Teoría + Práctica)
        try {
          const recData = await fetchPortalJson(
            context,
            `/Estudiante/RecursosCurso?id=${encodeURIComponent(course.Codigo)}&unid=${encodeURIComponent(unidad.Codigo)}&sem=${encodeURIComponent(sem.Codigo)}`,
          );

          const bloques = [
            ...(Array.isArray(recData?.ListaContenidosTeoria) ? recData.ListaContenidosTeoria : []),
            ...(Array.isArray(recData?.ListaContenidosPractica) ? recData.ListaContenidosPractica : []),
          ];

          for (const item of bloques) {
            const links = extractLinksFromHtml1(item.HTML1);
            const title = buildResourceTitle(item, `Recurso_${item.Codigo}`);

            if (links.length === 0) continue;

            links.forEach((lnk, linkIdx) => {
              const stableKey = item.Codigo != null && item.Codigo !== ''
                ? String(item.Codigo)
                : `${course.Codigo}_${sem.Codigo}_${title}`;
              const id = `rec_${stableKey}_${linkIdx}`;
              if (seenMaterialIds.has(id)) return;
              seenMaterialIds.add(id);

              allMaterials.push({
                id,
                course: courseName,
                courseCode,
                session: semanaName,
                title: links.length > 1 ? `${title} (${linkIdx + 1})` : title,
                description: cleanText(item.Descripcion),
                publishedBy: cleanText(item.Usuario),
                publishedAt: cleanText(item.Fecha),
                elementoHint: cleanText(item.Elemento),
                fileName: '',
                url: lnk.url,
                isLink: isProbablyExternalLink(lnk.url),
              });
              courseMaterialsCount += 1;
            });
          }
        } catch (err) {
          if (err.message === 'SESSION_EXPIRED') throw err;
          logger.warn(`Error leyendo recursos de ${courseLabel} / ${semanaName}`, err);
        }

        // 2b) Actividades, Tareas y Foros por sesión
        const asistencias = Array.isArray(sem.ListadoAsistencias) ? sem.ListadoAsistencias : [];
        for (const asis of asistencias) {
          // Capturar también enlaces de videoconferencia/grabación si el docente los publica
          if (asis.GrabacionConferencia && cleanText(asis.GrabacionConferencia)) {
            const recUrl = cleanText(asis.GrabacionConferencia);
            const id = `grab_${course.Codigo}_${sem.Codigo}_${cleanText(asis.TipoSesion)}_${cleanText(asis.FechaSesion)}`;
            if (!seenMaterialIds.has(id)) {
              seenMaterialIds.add(id);
              allMaterials.push({
                id,
                course: courseName,
                courseCode,
                session: semanaName,
                title: `Grabacion_${cleanText(asis.TipoSesion)}_${cleanText(asis.FechaSesion)}`,
                elementoHint: 'Enlace',
                url: recUrl,
                isLink: true,
              });
              courseMaterialsCount += 1;
            }
          }

          if (!asis.ListaContenidosTotal || asis.ListaContenidosTotal <= 0) continue;

          try {
            const actData = await fetchPortalJson(
              context,
              `/Estudiante/ActividadesTrabajosCurso?id=${encodeURIComponent(course.Codigo)}&codigoses=${encodeURIComponent(asis.CodigoSesionEncriptado)}&unid=${encodeURIComponent(unidad.Codigo)}&sem=${encodeURIComponent(sem.Codigo)}`,
            );

            const actividades = [
              ...(Array.isArray(actData?.ListaContenidos) ? actData.ListaContenidos : []),
              ...(Array.isArray(actData?.ListaContenidosDirecto) ? actData.ListaContenidosDirecto : []),
            ];

            const sesionLabel = `${cleanText(asis.TipoSesion)} ${cleanText(asis.FechaSesion)}`.trim();

            for (const act of actividades) {
              const stableActKey = act.Codigo != null && act.Codigo !== ''
                ? String(act.Codigo)
                : `${course.Codigo}_${sem.Codigo}_${cleanText(act.Denominacion)}`;
              const taskId = `act_${stableActKey}`;
              const guideLinks = extractLinksFromHtml1(act.HTML1);
              const guideUrls = guideLinks.map((l) => l.url);

              if (!seenTaskIds.has(taskId)) {
                seenTaskIds.add(taskId);
                const tipoTag = cleanText(act.TipoTareaActividad);
                const rawTitle = cleanText(act.Denominacion) || `Actividad_${act.Codigo}`;
                const displayTitle = tipoTag && tipoTag.toUpperCase() !== 'TAREA'
                  ? `[${tipoTag}] ${rawTitle}`
                  : rawTitle;

                allTasks.push({
                  id: taskId,
                  course: courseName,
                  courseCode,
                  session: `${semanaName} (${sesionLabel})`,
                  title: displayTitle,
                  details: buildTaskDetails(act, {
                    unidad: unidadName,
                    semana: semanaName,
                    sesionLabel,
                    guideUrls,
                  }),
                  dueDate: cleanText(act.FechaFinFormat),
                  openDate: cleanText(act.FechaInicioFormat),
                  status: act.Estado === 1 ? 'Abierto' : 'Cerrado',
                  url: guideUrls[0] || config.sessionsUrl,
                  portalUrl: config.sessionsUrl,
                });
                courseTasksCount += 1;
              }

              // Si la tarea/foro tiene un Archivo Guía adjunto en HTML1, registrarlo también como material descargable
              guideLinks.forEach((lnk, linkIdx) => {
                const matId = `actfile_${stableActKey}_${linkIdx}`;
                if (seenMaterialIds.has(matId)) return;
                seenMaterialIds.add(matId);

                allMaterials.push({
                  id: matId,
                  course: courseName,
                  courseCode,
                  session: semanaName,
                  title: `Guia_Tarea_${cleanText(act.Denominacion) || act.Codigo}`,
                  description: cleanText(act.Descripcion),
                  publishedBy: cleanText(act.Usuario),
                  publishedAt: cleanText(act.Fecha),
                  elementoHint: cleanText(act.Elemento),
                  fileName: '',
                  url: lnk.url,
                  isLink: isProbablyExternalLink(lnk.url),
                });
                courseMaterialsCount += 1;
              });
            }
          } catch (err) {
            if (err.message === 'SESSION_EXPIRED') throw err;
            logger.warn(`Error leyendo actividades de ${courseLabel} / ${semanaName}`, err);
          }
        }
      }
    }

    logger.info(`  → ${courseTasksCount} actividad(es)/tarea(s), ${courseMaterialsCount} material(es) encontrados.`);
  }

  return {
    coursesCount: courses.length,
    tasks: allTasks,
    materials: allMaterials,
  };
}
