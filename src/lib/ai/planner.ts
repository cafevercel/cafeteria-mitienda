import { ChatCompletionMessage, parseAiPlanJson } from './query-pipeline';

export interface PlannedSubQuery {
  titulo: string;
  pregunta: string;
}

export function shouldPlanQuery(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (trimmed.length >= 380) return true;
  const numberedItems = trimmed.match(/(?:^|\n)\s*\d+[\.\)]\s+/g);
  return (numberedItems?.length ?? 0) >= 2;
}

export async function planComplexQuery(params: {
  userQuestion: string;
  generateCompletion: (messages: ChatCompletionMessage[], temperature: number) => Promise<string>;
}): Promise<PlannedSubQuery[]> {
  const { userQuestion, generateCompletion } = params;

  const systemMsg = `Eres un planificador de consultas SQL para una tienda/cafetería en PostgreSQL.
Tu trabajo es dividir una solicitud analítica compleja en 2 a 4 sub-preguntas independientes y concretas, de modo que cada sub-pregunta pueda resolverse con UNA sola consulta SQL rápida (SELECT) sobre tablas como ventas, productos, usuario_productos, usuarios, gastos, merma.

REGLAS ESTRICTAS:
1. Cada sub-pregunta debe conservar TODAS las restricciones clave del prompt original que apliquen (ej. stock_disponible > 0 en cada sucursal, período de 90 días, sucursales exactas como "ML Dorticos" y "ML Santa Elena", top N, umbrales).
2. NO incluyas sub-preguntas de redacción pura (como "arma un plan 30/60/90 días"); concéntrate únicamente en las sub-consultas de DATOS necesarias para luego redactar todo el informe.
3. Máximo 4 sub-preguntas. Si con 1 sola consulta basta, devuelve solo 1.
4. Devuelve ÚNICAMENTE JSON válido con este formato:
{
  "sub_consultas": [
    { "titulo": "Top 20 por ganancia con stock > 0", "pregunta": "..." },
    { "titulo": "Baja rotación y margen bajo con stock > 0", "pregunta": "..." }
  ]
}`;

  const userMsg = `SOLICITUD DEL USUARIO:\n"""\n${userQuestion.slice(0, 6000)}\n"""\n\nDevuelve únicamente el JSON con "sub_consultas".`;

  const raw = await generateCompletion(
    [
      { role: 'system', content: systemMsg },
      { role: 'user', content: userMsg },
    ],
    0.1
  );

  // Reusar parseo tolerante de JSON
  const cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim();
  let parsed: any = null;
  try {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    const candidate = start !== -1 && end > start ? cleaned.slice(start, end + 1) : cleaned;
    parsed = JSON.parse(candidate);
  } catch {
    try {
      parsed = parseAiPlanJson(raw);
    } catch {
      parsed = null;
    }
  }

  const list = Array.isArray(parsed?.sub_consultas) ? parsed.sub_consultas : [];
  const valid: PlannedSubQuery[] = list
    .filter(
      (item: any) =>
        item &&
        typeof item.pregunta === 'string' &&
        item.pregunta.trim().length > 5
    )
    .slice(0, 4)
    .map((item: any, idx: number) => ({
      titulo:
        typeof item.titulo === 'string' && item.titulo.trim()
          ? item.titulo.trim().slice(0, 80)
          : `Sub-consulta ${idx + 1}`,
      pregunta: item.pregunta.trim(),
    }));

  if (valid.length === 0) {
    return [{ titulo: 'Consulta principal', pregunta: userQuestion }];
  }

  return valid;
}
