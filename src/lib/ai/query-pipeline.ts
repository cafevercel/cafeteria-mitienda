import { query } from '@/lib/db';
import { SYSTEM_SCHEMA_CONTEXT } from './schema-context';
import {
  resolveQueryEntities,
  getRealSchemaColumnsText,
  findSuggestionsForZeroRowSql,
} from './entity-resolver';

export interface AiQueryResult {
  respuesta: string;
  sqlEjecutado?: string;
  filas?: any[];
  error?: string;
  tiempoMs?: number;
}

export interface ChatCompletionMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type CompletionStage = 'sql' | 'interpret';

export type GenerateCompletionFn = (
  messages: ChatCompletionMessage[],
  temperature: number,
  stage?: CompletionStage,
  timeoutMs?: number
) => Promise<string>;

interface SqlPlan {
  sql?: string;
  intencion?: string;
  requiere_sql?: boolean;
  mensaje_directo?: string;
}

/**
 * Elimina comentarios SQL (-- y /* * /) fuera de literales de texto '...'
 */
function stripSqlCommentsSafely(sql: string): string {
  let out = '';
  let i = 0;
  let inSingleQuote = false;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === "'") {
      out += ch;
      if (inSingleQuote && next === "'") {
        // Comilla escapada ''
        out += next;
        i += 2;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      i++;
      continue;
    }

    if (!inSingleQuote) {
      if (ch === '-' && next === '-') {
        while (i < sql.length && sql[i] !== '\n') i++;
        out += ' ';
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
        i += 2;
        out += ' ';
        continue;
      }
    }

    out += ch;
    i++;
  }

  return out.trim();
}

/**
 * Verifica si existe la palabra clave LIMIT en el nivel superior (profundidad de paréntesis 0)
 */
function hasTopLevelLimit(sql: string): boolean {
  let depth = 0;
  let inSingleQuote = false;
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      if (inSingleQuote && sql[i + 1] === "'") {
        i += 2;
        continue;
      }
      inSingleQuote = !inSingleQuote;
    } else if (!inSingleQuote) {
      if (ch === '(') depth++;
      else if (ch === ')' && depth > 0) depth--;
      else if (depth === 0) {
        const sub = sql.slice(i);
        if (/^LIMIT\b/i.test(sub)) {
          const prev = i === 0 ? ' ' : sql[i - 1];
          if (/[\s)]/.test(prev)) {
            return true;
          }
        }
      }
    }
    i++;
  }
  return false;
}

/**
 * Reemplaza el contenido de literales de texto '...' por '' para evitar falsos positivos
 * al validar palabras clave prohibidas en SQL.
 */
function stripSqlStringLiterals(sql: string): string {
  let out = '';
  let i = 0;
  let inSingleQuote = false;

  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      if (!inSingleQuote) {
        inSingleQuote = true;
        out += "''";
      } else if (sql[i + 1] === "'") {
        i += 2;
        continue;
      } else {
        inSingleQuote = false;
      }
      i++;
      continue;
    }
    if (!inSingleQuote) {
      out += ch;
    }
    i++;
  }

  return out;
}

// Sanitizador y validador de seguridad SQL
export function validateAndSanitizeSql(rawSql: string): string {
  let sqlClean = rawSql.replace(/```sql/gi, '').replace(/```/g, '').trim();
  sqlClean = stripSqlCommentsSafely(sqlClean);

  if (sqlClean.endsWith(';')) {
    sqlClean = sqlClean.slice(0, -1).trim();
  }

  const sqlWithoutLiterals = stripSqlStringLiterals(sqlClean);
  const upper = sqlWithoutLiterals.trim().toUpperCase();

  if (!upper.startsWith('SELECT') && !upper.startsWith('WITH')) {
    throw new Error('Por motivos de seguridad, solo se permiten consultas de lectura (SELECT).');
  }

  const forbiddenPatterns = [
    /\bINSERT\b/i,
    /\bUPDATE\b/i,
    /\bDELETE\b/i,
    /\bDROP\b/i,
    /\bALTER\b/i,
    /\bTRUNCATE\b/i,
    /\bCREATE\b/i,
    /\bGRANT\b/i,
    /\bREVOKE\b/i,
    /\bEXEC\b/i,
    /\bEXECUTE\b/i,
    /\bCALL\b/i,
    /\bCOPY\b/i,
    /\bINTO\b/i,
    /\bPG_SLEEP\b/i,
    /\bINFORMATION_SCHEMA\b/i,
    /\bPG_CATALOG\b/i,
    /\bPG_STAT_/i,
    /\bPG_ROLES\b/i,
    /\bPG_USER\b/i,
    /\bPG_SHADOW\b/i,
    /\bPG_AUTHID\b/i,
    /\bCURRENT_SETTING\b/i,
    /\bPASSWORD\b/i,
    /;\s*[A-Z]/i,
  ];

  for (const pattern of forbiddenPatterns) {
    if (pattern.test(sqlWithoutLiterals)) {
      throw new Error('Consulta rechazada por seguridad: comando o columna no autorizada detectada.');
    }
  }

  if (!hasTopLevelLimit(sqlClean)) {
    sqlClean += ' LIMIT 500';
  } else {
    sqlClean = sqlClean.replace(/\bLIMIT\s+(\d+)\s*$/i, (_m, numStr) => {
      const n = parseInt(numStr, 10);
      return `LIMIT ${Math.min(Number.isFinite(n) && n > 0 ? n : 500, 500)}`;
    });
  }

  return sqlClean;
}

/**
 * Extrae el primer objeto JSON balanceado {...} respetando cadenas de texto.
 */
function extractFirstBalancedJsonObject(text: string): string {
  const start = text.indexOf('{');
  if (start === -1) return text;

  let depth = 0;
  let inString = false;

  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') {
        i++; // saltar carácter escapado
        continue;
      }
      if (c === '"') {
        inString = false;
      }
    } else {
      if (c === '"') {
        inString = true;
      } else if (c === '{') {
        depth++;
      } else if (c === '}') {
        depth--;
        if (depth === 0) {
          return text.slice(start, i + 1);
        }
      }
    }
  }

  return text.slice(start);
}

/**
 * Parser JSON tolerante a saltos de línea sin escapar dentro de cadenas SQL devueltas por LLMs
 */
export function parseAiPlanJson(rawReply: string): SqlPlan {
  const cleaned = rawReply.replace(/```json/gi, '').replace(/```/g, '').trim();
  const candidate = extractFirstBalancedJsonObject(cleaned);

  try {
    return JSON.parse(candidate);
  } catch {
    // Reemplazar saltos de línea literales y tabulaciones dentro de valores JSON de cadena
    let escaped = '';
    let inString = false;
    for (let i = 0; i < candidate.length; i++) {
      const c = candidate[i];
      if (inString) {
        if (c === '\\' && i + 1 < candidate.length) {
          escaped += c + candidate[i + 1];
          i++;
          continue;
        }
        if (c === '"') {
          inString = false;
          escaped += c;
        } else if (c === '\n') {
          escaped += '\\n';
        } else if (c === '\r') {
          escaped += ' ';
        } else if (c === '\t') {
          escaped += ' ';
        } else {
          escaped += c;
        }
      } else {
        if (c === '"') {
          inString = true;
        }
        escaped += c;
      }
    }

    try {
      return JSON.parse(escaped);
    } catch {
      // Fallback: si devolvió SQL directo sin JSON válido
      const sqlBlockMatch = rawReply.match(/```sql\s*([\s\S]*?)```/i) || rawReply.match(/\b(WITH|SELECT)\b[\s\S]+/i);
      if (sqlBlockMatch) {
        return {
          sql: (sqlBlockMatch[1] || sqlBlockMatch[0]).trim(),
          intencion: 'consulta_extraida',
          requiere_sql: true,
        };
      }
      throw new Error('No se pudo interpretar la respuesta estructurada del modelo.');
    }
  }
}

function shouldAttemptZeroRowRecovery(sql: string): { shouldRetry: boolean; reason: string } {
  const lower = sql.toLowerCase();

  // Trampa conocida: ventas.vendedor_id es siempre NULL en esta DB
  if (/\bventas\b/.test(lower) && /\bvendedor_id\b/.test(lower)) {
    return {
      shouldRetry: true,
      reason: 'La columna ventas.vendedor_id está NULL en todos los registros de la base de datos. Debes usar ventas.vendedor para unir o filtrar por sucursal/vendedor.',
    };
  }

  // Consultó solo productos.cantidad sin mirar usuario_productos (almacén central suele estar en 0)
  if (/\bproductos\b/.test(lower) && !/\busuario_productos\b/.test(lower) && /\bcantidad\s*>/.test(lower)) {
    return {
      shouldRetry: true,
      reason: 'El almacén central (productos.cantidad) actualmente está en 0 para los artículos; el stock operativo disponible se encuentra en usuario_productos.cantidad unido a usuarios.',
    };
  }

  // Filtró usando cadenas de texto literales (= '...', ILIKE '...' o IN ('...'))
  if (/(?:ilike|like|=)\s*'[^']+'/i.test(sql) || /\bIN\s*\(\s*'[^']+'/i.test(sql)) {
    return {
      shouldRetry: true,
      reason: 'Un filtro de texto literal devolvió 0 filas; verifica posibles variantes ortográficas, tildes, espacios finales o sinónimos en el catálogo.',
    };
  }

  return { shouldRetry: false, reason: '' };
}

function getLocalDateContext(now: Date): {
  fechaHoy: string;
  diaSemana: string;
  anio: number;
  mes: number;
} {
  const tz = 'America/Havana';
  const fechaHoy = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const rawDay = new Intl.DateTimeFormat('es-ES', {
    timeZone: tz,
    weekday: 'long',
  }).format(now);
  const diaSemana = rawDay.charAt(0).toUpperCase() + rawDay.slice(1);
  const [anioStr, mesStr] = fechaHoy.split('-');
  return {
    fechaHoy,
    diaSemana,
    anio: Number(anioStr) || now.getFullYear(),
    mes: Number(mesStr) || now.getMonth() + 1,
  };
}

export type SqlStageResult =
  | {
      type: 'direct';
      respuesta: string;
      tiempoMs: number;
    }
  | {
      type: 'error';
      respuesta: string;
      sqlEjecutado?: string;
      error: string;
      tiempoMs: number;
    }
  | {
      type: 'data';
      sqlEjecutado: string;
      filas: any[];
      totalFilas: number;
      tiempoMs: number;
    };

export interface InterpretationDataset {
  titulo: string;
  sqlEjecutado: string;
  filas: any[];
  totalFilas?: number;
}

export function buildInterpretationMessages(params: {
  userQuestion: string;
  sqlEjecutado?: string;
  filas?: any[];
  totalFilas?: number;
  datasets?: InterpretationDataset[];
}): ChatCompletionMessage[] {
  const { userQuestion, sqlEjecutado = '', filas = [], totalFilas, datasets } = params;
  const { fechaHoy, diaSemana } = getLocalDateContext(new Date());

  let dataSection = '';
  if (Array.isArray(datasets) && datasets.length > 0) {
    dataSection = datasets
      .map((ds, idx) => {
        const dsRows = Array.isArray(ds.filas) ? ds.filas.slice(0, 45) : [];
        const dsTotal = typeof ds.totalFilas === 'number' ? ds.totalFilas : (ds.filas?.length ?? 0);
        const note =
          dsTotal > dsRows.length
            ? ` (mostrando ${dsRows.length} de ${dsTotal})`
            : '';
        return `--- BLOQUE ${idx + 1}: ${ds.titulo} ---
SQL: ${ds.sqlEjecutado}
DATOS (${dsTotal} registros${note}):
${JSON.stringify(dsRows)}`;
      })
      .join('\n\n');
  } else {
    const rowsForPrompt = filas.slice(0, 60);
    const totalCount = typeof totalFilas === 'number' ? totalFilas : filas.length;
    const truncationNote =
      totalCount > rowsForPrompt.length
        ? `\n(Nota: se muestran las primeras ${rowsForPrompt.length} de ${totalCount} filas totales devueltas).`
        : '';
    dataSection = `CONSULTA SQL EJECUTADA (ya resuelta sobre las columnas reales de PostgreSQL):
${sqlEjecutado}

DATOS REALES OBTENIDOS (${totalCount} registros):${truncationNote}
${JSON.stringify(rowsForPrompt)}`;
  }

  const promptInterpretacion = `
Eres el Asistente Financiero y de Negocios de "Mi Tienda / Cafetería".
Fecha de hoy: ${fechaHoy} (${diaSemana}).

PREGUNTA ORIGINAL DEL USUARIO:
"${userQuestion}"

${dataSection}

INSTRUCCIÓN DE REDACCIÓN:
- Responde directamente con un tono ejecutivo, sobrio, formal y analítico, integrando todos los bloques de datos en un único informe coherente.
- ESTRICTAMENTE PROHIBIDO EL USO DE EMOJIS o íconos decorativos en todo el texto.
- Si el usuario escribió nombres con errores ortográficos, abreviaturas o utilizó nombres de columnas que no existen literalmente (como stock_disponible, sucursal, costo, categoria, descripcion, etc.), interpreta y responde con naturalidad sobre las equivalencias reales consultadas (y si aporta claridad, indica brevemente cómo se homologó el término).
- Si hay cifras de dinero, usa formato de moneda estándar (ej. $1,250.00).
- Si hay márgenes o tasas, exprésalos con dos decimales y símbolo de porcentaje (ej. 35.40%).
- Si hay comparativas o listas de registros, organízalas en tablas Markdown claras y ordenadas.
- Si no hubo registros en el período o filtro indicado, indícalo con precisión y sugiere verificar otro rango o sucursal si aplica.
- Si identificas una anomalía o punto de atención relevante, agrégalo al final bajo el encabezado 'Observación analítica:' de forma concisa.
`;

  return [
    {
      role: 'system',
      content: 'Eres un asistente financiero y de analítica de negocios experto, preciso y conciso. Nunca uses emojis.',
    },
    { role: 'user', content: promptInterpretacion },
  ];
}

export async function executeAiSqlStage(params: {
  userQuestion: string;
  providerLabel: string;
  generateCompletion: GenerateCompletionFn;
  history?: ChatCompletionMessage[];
  deadlineMs?: number;
}): Promise<SqlStageResult> {
  const { userQuestion, generateCompletion, history = [], deadlineMs } = params;
  const inicio = Date.now();
  const effectiveDeadline = deadlineMs ?? inicio + 50000;
  const getRemainingMs = () => Math.max(0, effectiveDeadline - Date.now());

  const { fechaHoy, diaSemana, anio, mes } = getLocalDateContext(new Date());

  // Paso 0: Pre-resolución inteligente de entidades con tolerancia ortográfica y fonética
  const entities = await resolveQueryEntities(userQuestion);

  const systemPrompt = `
${SYSTEM_SCHEMA_CONTEXT}

INFORMACIÓN TEMPORAL ACTUAL:
- Fecha de hoy: ${fechaHoy} (${diaSemana})
- Año actual: ${anio}
- Mes actual: ${mes}
${entities.formattedHint}
`;

  const userSqlPrompt = `
PREGUNTA DEL USUARIO:
"${userQuestion}"

INSTRUCCIONES DE GENERACIÓN:
1. Interpreta la intención de negocio aunque haya faltas de ortografía, abreviaturas, tildes omitidas o nombres de columnas que NO existen en la base de datos (traduce cualquier campo ficticio o conceptual usando el DICCIONARIO DE INTERPRETACIÓN del sistema).
2. Genera ÚNICAMENTE una consulta SQL SELECT (o WITH) válida en PostgreSQL usando EXCLUSIVAMENTE tablas y columnas reales.
3. Si en "ENTIDADES DETECTADAS EN LA BASE DE DATOS" aparecen sucursales, secciones o productos que coinciden con la consulta, úsalos en tu filtro WHERE (respetando si es una pregunta general de toda una sucursal sin filtrar a un único producto).
4. Devuelve tu respuesta estrictamente en JSON:
{
  "sql": "SELECT ...",
  "intencion": "Breve descripción de la consulta e interpretación de columnas aplicadas",
  "requiere_sql": true
}
Si la pregunta es únicamente un saludo o conversación general sin necesidad de consultar la base de datos:
{
  "sql": "",
  "intencion": "conversacion",
  "requiere_sql": false,
  "mensaje_directo": "Sistema de consultas y analítica listo. Puede solicitar reportes de ventas por fecha, márgenes de ganancia, auditoría de inventario o comparativas de rendimiento por sucursal."
}
No incluyas texto ni explicaciones fuera del JSON.
`;

  const sanitizedHistory = history
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-6);

  let parsedPlan: SqlPlan = {};
  try {
    const rawSqlReply = await generateCompletion(
      [
        { role: 'system', content: systemPrompt },
        ...sanitizedHistory,
        { role: 'user', content: userSqlPrompt },
      ],
      0.1,
      'sql',
      Math.min(15000, getRemainingMs())
    );
    parsedPlan = parseAiPlanJson(rawSqlReply);
  } catch (err: any) {
    console.error(`Error al generar SQL (${params.providerLabel}):`, err);
    return {
      type: 'error',
      respuesta: err.message || 'Tuve un problema al interpretar tu consulta. Por favor, intenta reformularla.',
      error: err.message || 'Error al generar SQL',
      tiempoMs: Date.now() - inicio,
    };
  }

  if (!parsedPlan.requiere_sql || !parsedPlan.sql) {
    return {
      type: 'direct',
      respuesta:
        parsedPlan.mensaje_directo ||
        'Sistema de consultas listo. Indíqueme qué análisis de ventas, inventario, márgenes o sucursales desea revisar.',
      tiempoMs: Date.now() - inicio,
    };
  }

  // Paso 2 y 3: Validación + Ejecución con auto-corrección (presupuesto separado para sintaxis y 0 filas)
  let sqlFinal = '';
  let dbRows: any[] = [];
  let lastDbError: any = null;
  let zeroRowRetried = false;
  let syntaxRetries = 0;
  const maxSyntaxRetries = 1;
  const maxTotalAttempts = 3;

  for (let attempt = 1; attempt <= maxTotalAttempts; attempt++) {
    try {
      sqlFinal = validateAndSanitizeSql(parsedPlan.sql || '');
    } catch (securityError: any) {
      return {
        type: 'error',
        respuesta: securityError.message,
        sqlEjecutado: parsedPlan.sql,
        error: securityError.message,
        tiempoMs: Date.now() - inicio,
      };
    }

    try {
      const dbTimeoutMs = Math.max(3000, Math.min(12000, getRemainingMs()));
      let dbTimer: ReturnType<typeof setTimeout> | undefined;
      const queryResult = await Promise.race([
        query(sqlFinal),
        new Promise<never>((_, reject) => {
          dbTimer = setTimeout(
            () => reject(new Error(`La consulta SQL excedió ${Math.round(dbTimeoutMs / 1000)}s en PostgreSQL.`)),
            dbTimeoutMs
          );
        }),
      ]).finally(() => {
        if (dbTimer) clearTimeout(dbTimer);
      });
      dbRows = queryResult.rows || [];
      lastDbError = null;

      // Paso 4: Recuperación inteligente ante 0 filas por posibles filtros rígidos o trampas del esquema
      if (dbRows.length === 0 && !zeroRowRetried && attempt < maxTotalAttempts && getRemainingMs() > 10000) {
        const recovery = shouldAttemptZeroRowRecovery(sqlFinal);
        if (recovery.shouldRetry) {
          zeroRowRetried = true;
          const zeroSuggestions = await findSuggestionsForZeroRowSql(sqlFinal);
          const retryPrompt = `
La consulta SQL se ejecutó pero devolvió 0 filas:
${sqlFinal}

MOTIVO PROBABLE:
${recovery.reason}
${zeroSuggestions}

Revisa la consulta anterior para la pregunta "${userQuestion}". Si es posible ampliarla con tolerancia ortográfica (translate(lower(...))), usando los IDs correctos o consultando usuario_productos / ventas.vendedor según corresponda, devuelve un nuevo JSON con "sql" corregido. Si confirmas que los filtros ya eran exactos y simplemente no hubo actividad en ese rango, devuelve la misma consulta.
`;
          try {
            const correctedReply = await generateCompletion(
              [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userSqlPrompt },
                { role: 'assistant', content: JSON.stringify(parsedPlan) },
                { role: 'user', content: retryPrompt },
              ],
              0.1,
              'sql',
              Math.min(12000, getRemainingMs())
            );
            const nextPlan = parseAiPlanJson(correctedReply);
            if (nextPlan.sql && nextPlan.sql.trim() !== (parsedPlan.sql || '').trim()) {
              parsedPlan = nextPlan;
              continue;
            }
          } catch {
            // Si falla la re-evaluación, mantenemos el resultado vacío legítimo
          }
        }
      }

      break;
    } catch (dbError: any) {
      lastDbError = dbError;
      console.warn(`Intento ${attempt} falló en PostgreSQL (${dbError.message}):`, sqlFinal);

      if (syntaxRetries >= maxSyntaxRetries || attempt >= maxTotalAttempts || getRemainingMs() < 8000) {
        break;
      }
      syntaxRetries++;

      // Auto-corrección ante errores de columna inexistente, relación, función no instalada o tipos
      const realSchemaCols = await getRealSchemaColumnsText(sqlFinal);
      const fixPrompt = `
La consulta SQL que generaste falló al ejecutarse en PostgreSQL:
ERROR EXACTA DE POSTGRESQL: ${dbError.message}

CONSULTA SQL QUE FALLÓ:
${sqlFinal}

COLUMNAS REALES DISPONIBLES EN LAS TABLAS DEL ESQUEMA:
${realSchemaCols}

INSTRUCCIONES DE CORRECCIÓN:
- Reemplaza cualquier columna ficticia o inexistente (ej. stock_disponible -> up.cantidad, descripcion -> p.nombre, sucursal -> u.nombre, etc.) por las columnas REALES listadas arriba.
- Si falló por unaccent() o similarity(), recuerda que NO están instaladas; usa translate(lower(TRIM(col)), 'áéíóúüñ', 'aeiouun').
- Si falló por GROUP BY o tipos de datos, corrige las agregaciones o casts (::text / ::integer).
- Devuelve ÚNICAMENTE el JSON corregido con "sql", "intencion" y "requiere_sql": true.
`;
      try {
        const fixedReply = await generateCompletion(
          [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userSqlPrompt },
            { role: 'assistant', content: JSON.stringify(parsedPlan) },
            { role: 'user', content: fixPrompt },
          ],
          0.1,
          'sql',
          Math.min(12000, getRemainingMs())
        );
        parsedPlan = parseAiPlanJson(fixedReply);
        if (!parsedPlan.sql) break;
      } catch (retryGenErr: any) {
        lastDbError = retryGenErr;
        break;
      }
    }
  }

  if (lastDbError) {
    console.error('Error definitivo ejecutando SQL en DB:', lastDbError, 'Query:', sqlFinal);
    return {
      type: 'error',
      respuesta: `No pude completar la consulta en la base de datos tras intentar corregir la sintaxis SQL. (${lastDbError.message})`,
      sqlEjecutado: sqlFinal,
      error: lastDbError.message,
      tiempoMs: Date.now() - inicio,
    };
  }

  return {
    type: 'data',
    sqlEjecutado: sqlFinal,
    filas: dbRows.slice(0, 60),
    totalFilas: dbRows.length,
    tiempoMs: Date.now() - inicio,
  };
}

export async function runAiSqlPipeline(params: {
  userQuestion: string;
  providerLabel: string;
  generateCompletion: GenerateCompletionFn;
  history?: ChatCompletionMessage[];
  deadlineMs?: number;
}): Promise<AiQueryResult> {
  const inicio = Date.now();
  const effectiveDeadline = params.deadlineMs ?? inicio + 50000;
  const getRemainingMs = () => Math.max(0, effectiveDeadline - Date.now());

  const sqlStage = await executeAiSqlStage(params);

  if (sqlStage.type === 'direct') {
    return {
      respuesta: sqlStage.respuesta,
      tiempoMs: sqlStage.tiempoMs,
    };
  }

  if (sqlStage.type === 'error') {
    return {
      respuesta: sqlStage.respuesta,
      sqlEjecutado: sqlStage.sqlEjecutado,
      error: sqlStage.error,
      tiempoMs: sqlStage.tiempoMs,
    };
  }

  const { sqlEjecutado, filas, totalFilas } = sqlStage;

  if (getRemainingMs() < 5000) {
    return {
      respuesta: `Obtuve ${totalFilas} resultados de la base de datos (resumen directo por límite de tiempo):\n\`\`\`json\n${JSON.stringify(filas.slice(0, 20), null, 2)}\n\`\`\``,
      sqlEjecutado,
      filas: filas.slice(0, 20),
      tiempoMs: Date.now() - inicio,
    };
  }

  const interpretMessages = buildInterpretationMessages({
    userQuestion: params.userQuestion,
    sqlEjecutado,
    filas,
    totalFilas,
  });

  try {
    const respuestaFinal = await params.generateCompletion(
      interpretMessages,
      0.3,
      'interpret',
      Math.min(18000, getRemainingMs())
    );

    return {
      respuesta: respuestaFinal,
      sqlEjecutado,
      filas: filas.slice(0, 20),
      tiempoMs: Date.now() - inicio,
    };
  } catch (interpretationError: any) {
    console.error(`Error al interpretar respuesta (${params.providerLabel}):`, interpretationError);
    const errMsg = String(interpretationError?.message || '');
    const isProviderFatal =
      errMsg.includes('CRÉDITOS_INSUFICIENTES') ||
      errMsg.includes('CLAVE_INVÁLIDA') ||
      errMsg.includes('API_KEY') ||
      errMsg.includes('límite de consultas');

    if (isProviderFatal) {
      return {
        respuesta: errMsg,
        sqlEjecutado,
        filas: filas.slice(0, 20),
        error: errMsg,
        tiempoMs: Date.now() - inicio,
      };
    }

    return {
      respuesta: `Obtuve ${totalFilas} resultados de la base de datos:\n\`\`\`json\n${JSON.stringify(filas.slice(0, 20), null, 2)}\n\`\`\``,
      sqlEjecutado,
      filas: filas.slice(0, 20),
      tiempoMs: Date.now() - inicio,
    };
  }
}
