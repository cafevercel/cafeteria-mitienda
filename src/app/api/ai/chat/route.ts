import { NextRequest, NextResponse } from 'next/server';
import { processBusinessQueryOpenRouter, AVAILABLE_MODELS, DEFAULT_MODEL } from '@/lib/ai/openrouter';
import { processBusinessQuery, GEMINI_MODEL } from '@/lib/ai/gemini';
import { ChatCompletionMessage } from '@/lib/ai/query-pipeline';
import { authenticateAiAdmin } from '@/lib/ai/auth';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const auth = authenticateAiAdmin(request);
  if (auth.errorResponse) return auth.errorResponse;

  const proveedor = process.env.OPENROUTER_API_KEY ? 'OpenRouter' : 'Gemini';
  return NextResponse.json({
    proveedor,
    openrouterConfigurado: Boolean(process.env.OPENROUTER_API_KEY),
    geminiConfigurado: Boolean(process.env.GEMINI_API_KEY),
    modelos: AVAILABLE_MODELS,
    modeloPorDefecto: DEFAULT_MODEL,
    geminiModelo: GEMINI_MODEL,
  });
}

export async function POST(request: NextRequest) {
  const auth = authenticateAiAdmin(request);
  if (auth.errorResponse) return auth.errorResponse;

  try {
    const body = await request.json().catch(() => ({}));
    const { mensaje, modelo, historial } = body;

    if (!mensaje || typeof mensaje !== 'string' || !mensaje.trim()) {
      return NextResponse.json(
        { error: 'El campo "mensaje" es requerido y no puede estar vacío.' },
        { status: 400 }
      );
    }

    const validHistory: ChatCompletionMessage[] = Array.isArray(historial)
      ? historial
          .filter(
            (m: any) =>
              m &&
              (m.role === 'user' || m.role === 'assistant') &&
              typeof m.content === 'string' &&
              m.content.trim().length > 0
          )
          .slice(-6)
          .map((m: any) => ({
            role: m.role as 'user' | 'assistant',
            content: m.content.trim().slice(0, 1500),
          }))
      : [];

    const validModelIds = new Set(AVAILABLE_MODELS.map((m) => m.id));
    const resolvedOpenRouterModel =
      typeof modelo === 'string' && validModelIds.has(modelo) ? modelo : DEFAULT_MODEL;

    let resultado;
    let proveedor = 'OpenRouter';
    const requestDeadline = Date.now() + 52000;

    if (process.env.OPENROUTER_API_KEY) {
      let openRouterFailed = false;
      // Reservar tiempo suficiente por si hay que ejecutar el fallback de Gemini
      const openRouterDeadline = process.env.GEMINI_API_KEY
        ? Math.min(requestDeadline - 18000, Date.now() + 26000)
        : requestDeadline;

      try {
        resultado = await processBusinessQueryOpenRouter(
          mensaje.trim(),
          resolvedOpenRouterModel,
          validHistory,
          openRouterDeadline
        );
        proveedor = 'OpenRouter';

        const isOpenRouterProviderError =
          Boolean(resultado.error) &&
          (!resultado.sqlEjecutado ||
            /OpenRouter|CRÉDITOS_INSUFICIENTES|CLAVE_INVÁLIDA|tardó demasiado/i.test(resultado.error || ''));

        if (isOpenRouterProviderError) {
          openRouterFailed = true;
        }
      } catch (err) {
        console.warn('No se pudo acceder a OpenRouter, intentando fallback a Gemini:', err);
        openRouterFailed = true;
      }

      if (openRouterFailed && process.env.GEMINI_API_KEY && requestDeadline - Date.now() >= 10000) {
        resultado = await processBusinessQuery(mensaje.trim(), validHistory, requestDeadline);
        proveedor = 'Gemini';
        resultado = {
          ...resultado,
          respuesta: `no se pudo acceder a openrouter, usando el fallback de Gemini\n\n${resultado.respuesta}`,
        };
      } else if (openRouterFailed && !resultado) {
        throw new Error('No se pudo acceder a OpenRouter y no hubo tiempo o clave para ejecutar el fallback de Gemini.');
      }
    } else {
      resultado = await processBusinessQuery(mensaje.trim(), validHistory, requestDeadline);
      proveedor = 'Gemini';
    }

    return NextResponse.json({
      ...resultado,
      proveedor,
      modeloUsadoId: proveedor === 'OpenRouter' ? resolvedOpenRouterModel : GEMINI_MODEL,
    }, {
      headers: {
        'Cache-Control': 'no-store, max-age=0',
      },
    });
  } catch (error: any) {
    console.error('Error en API /api/ai/chat:', error);
    return NextResponse.json(
      {
        error: error.message || 'Error interno al procesar la solicitud con IA.',
        respuesta: 'Ocurrió un error inesperado al procesar tu consulta. Por favor, intenta de nuevo.',
      },
      { status: 500 }
    );
  }
}
