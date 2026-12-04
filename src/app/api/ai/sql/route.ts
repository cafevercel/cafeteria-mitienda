import { NextRequest, NextResponse } from 'next/server';
import {
  executeSqlStageOpenRouter,
  AVAILABLE_MODELS,
  DEFAULT_MODEL,
} from '@/lib/ai/openrouter';
import { executeSqlStageGemini, GEMINI_MODEL } from '@/lib/ai/gemini';
import { ChatCompletionMessage, SqlStageResult } from '@/lib/ai/query-pipeline';
import { authenticateAiAdmin } from '@/lib/ai/auth';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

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

    const requestDeadline = Date.now() + 52000;
    let stageResult: SqlStageResult | undefined;
    let proveedor: 'OpenRouter' | 'Gemini' = 'OpenRouter';
    let fallbackNotice: string | undefined;

    if (process.env.OPENROUTER_API_KEY) {
      let openRouterFailed = false;
      const openRouterDeadline = process.env.GEMINI_API_KEY
        ? Math.min(requestDeadline - 18000, Date.now() + 26000)
        : requestDeadline;

      try {
        stageResult = await executeSqlStageOpenRouter(
          mensaje.trim(),
          resolvedOpenRouterModel,
          validHistory,
          openRouterDeadline
        );
        proveedor = 'OpenRouter';

        const isOpenRouterProviderError =
          stageResult.type === 'error' &&
          (!stageResult.sqlEjecutado ||
            /OpenRouter|CRÉDITOS_INSUFICIENTES|CLAVE_INVÁLIDA|tardó demasiado/i.test(stageResult.error || ''));

        if (isOpenRouterProviderError) {
          openRouterFailed = true;
        }
      } catch (err) {
        console.warn('No se pudo acceder a OpenRouter en /api/ai/sql, intentando fallback a Gemini:', err);
        openRouterFailed = true;
      }

      if (openRouterFailed && process.env.GEMINI_API_KEY && requestDeadline - Date.now() >= 10000) {
        stageResult = await executeSqlStageGemini(mensaje.trim(), validHistory, requestDeadline);
        proveedor = 'Gemini';
        fallbackNotice = 'no se pudo acceder a openrouter, usando el fallback de Gemini';
      } else if (openRouterFailed && !stageResult) {
        throw new Error('No se pudo acceder a OpenRouter y no hubo tiempo o clave para el fallback de Gemini.');
      }
    } else {
      stageResult = await executeSqlStageGemini(mensaje.trim(), validHistory, requestDeadline);
      proveedor = 'Gemini';
    }

    return NextResponse.json(
      {
        ...stageResult,
        proveedor,
        modeloUsadoId: proveedor === 'OpenRouter' ? resolvedOpenRouterModel : GEMINI_MODEL,
        ...(fallbackNotice ? { fallbackNotice } : {}),
      },
      {
        headers: {
          'Cache-Control': 'no-store, max-age=0',
        },
      }
    );
  } catch (error: any) {
    console.error('Error en API /api/ai/sql:', error);
    return NextResponse.json(
      {
        type: 'error',
        error: error.message || 'Error interno al procesar la consulta SQL.',
        respuesta: 'Ocurrió un error inesperado al consultar la base de datos. Por favor, intenta de nuevo.',
      },
      { status: 500 }
    );
  }
}
