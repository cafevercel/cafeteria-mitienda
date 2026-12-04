import { NextRequest, NextResponse } from 'next/server';
import {
  streamOpenRouter,
  AVAILABLE_MODELS,
  DEFAULT_MODEL,
} from '@/lib/ai/openrouter';
import { streamGemini, GEMINI_MODEL } from '@/lib/ai/gemini';
import { buildInterpretationMessages } from '@/lib/ai/query-pipeline';
import { authenticateAiAdmin } from '@/lib/ai/auth';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const auth = authenticateAiAdmin(request);
  if (auth.errorResponse) return auth.errorResponse;

  try {
    const body = await request.json().catch(() => ({}));
    const { pregunta, sqlEjecutado, filas, totalFilas, datasets, modelo, preferirGemini } = body;

    const hasDatasets = Array.isArray(datasets) && datasets.length > 0;
    const hasSingleSql = typeof sqlEjecutado === 'string' && sqlEjecutado.trim().length > 0;

    if (!pregunta || typeof pregunta !== 'string' || (!hasDatasets && !hasSingleSql)) {
      return NextResponse.json(
        { error: 'Se requieren "pregunta" y "sqlEjecutado" o "datasets" para interpretar los resultados.' },
        { status: 400 }
      );
    }

    const safeRows = Array.isArray(filas) ? filas : [];
    const messages = buildInterpretationMessages({
      userQuestion: pregunta,
      sqlEjecutado: hasSingleSql ? sqlEjecutado : undefined,
      filas: safeRows,
      totalFilas: typeof totalFilas === 'number' ? totalFilas : safeRows.length,
      datasets: hasDatasets ? datasets : undefined,
    });

    const validModelIds = new Set(AVAILABLE_MODELS.map((m) => m.id));
    const resolvedOpenRouterModel =
      typeof modelo === 'string' && validModelIds.has(modelo) ? modelo : DEFAULT_MODEL;

    const encoder = new TextEncoder();
    const inicio = Date.now();
    const requestDeadline = inicio + 54000;

    const stream = new ReadableStream({
      async start(controller) {
        const sendEvent = (payload: Record<string, unknown>) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        };

        let streamedAnyChunk = false;
        let usedOpenRouter = Boolean(process.env.OPENROUTER_API_KEY) && !preferirGemini;

        if (usedOpenRouter) {
          const openRouterTimeout = process.env.GEMINI_API_KEY ? 22000 : 48000;
          try {
            let sentMeta = false;
            for await (const delta of streamOpenRouter(messages, resolvedOpenRouterModel, 0.3, openRouterTimeout)) {
              if (!sentMeta) {
                sendEvent({
                  type: 'meta',
                  proveedor: 'OpenRouter',
                  modeloUsadoId: resolvedOpenRouterModel,
                });
                sentMeta = true;
              }
              streamedAnyChunk = true;
              sendEvent({ type: 'delta', text: delta });
            }
            sendEvent({ type: 'done', tiempoMs: Date.now() - inicio });
            controller.close();
            return;
          } catch (openRouterErr: any) {
            console.warn('Error en stream OpenRouter (/api/ai/interpret):', openRouterErr?.message);
            if (streamedAnyChunk || !process.env.GEMINI_API_KEY) {
              sendEvent({
                type: 'error',
                error: openRouterErr?.message || 'Error al interpretar con OpenRouter.',
              });
              controller.close();
              return;
            }
            // Fallback a Gemini si OpenRouter falló antes de emitir texto
          }
        }

        // Camino Gemini (directo o fallback)
        try {
          const remainingMs = Math.max(8000, requestDeadline - Date.now());
          sendEvent({
            type: 'meta',
            proveedor: 'Gemini',
            modeloUsadoId: GEMINI_MODEL,
            ...(usedOpenRouter
              ? { fallbackNotice: 'no se pudo acceder a openrouter, usando el fallback de Gemini' }
              : {}),
          });

          for await (const delta of streamGemini(messages, 0.3, remainingMs)) {
            sendEvent({ type: 'delta', text: delta });
          }

          sendEvent({ type: 'done', tiempoMs: Date.now() - inicio });
        } catch (geminiErr: any) {
          sendEvent({
            type: 'error',
            error: geminiErr?.message || 'Error al interpretar con Google Gemini.',
          });
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  } catch (error: any) {
    console.error('Error en API /api/ai/interpret:', error);
    return NextResponse.json(
      { error: error.message || 'Error interno al iniciar el stream de interpretación.' },
      { status: 500 }
    );
  }
}
