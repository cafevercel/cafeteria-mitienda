import { NextRequest, NextResponse } from 'next/server';
import { authenticateAiAdmin } from '@/lib/ai/auth';
import { callOpenRouter, DEFAULT_MODEL } from '@/lib/ai/openrouter';
import { callGemini, GEMINI_MODEL } from '@/lib/ai/gemini';
import { planComplexQuery, PlannedSubQuery } from '@/lib/ai/planner';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const auth = authenticateAiAdmin(request);
  if (auth.errorResponse) return auth.errorResponse;

  try {
    const body = await request.json().catch(() => ({}));
    const { mensaje } = body;

    if (!mensaje || typeof mensaje !== 'string' || !mensaje.trim()) {
      return NextResponse.json(
        { error: 'El campo "mensaje" es requerido.' },
        { status: 400 }
      );
    }

    const question = mensaje.trim();
    let subQueries: PlannedSubQuery[] = [];
    let proveedor: 'OpenRouter' | 'Gemini' = 'OpenRouter';
    let fallbackNotice: string | undefined;

    if (process.env.OPENROUTER_API_KEY) {
      let openRouterFailed = false;
      try {
        subQueries = await planComplexQuery({
          userQuestion: question,
          generateCompletion: (msgs, temp) =>
            callOpenRouter(msgs, DEFAULT_MODEL, temp, 'sql', 12000),
        });
        proveedor = 'OpenRouter';
      } catch (err) {
        console.warn('No se pudo acceder a OpenRouter en /api/ai/plan, intentando fallback a Gemini:', err);
        openRouterFailed = true;
      }

      if (openRouterFailed && process.env.GEMINI_API_KEY) {
        subQueries = await planComplexQuery({
          userQuestion: question,
          generateCompletion: (msgs, temp) => callGemini(msgs, temp, 15000),
        });
        proveedor = 'Gemini';
        fallbackNotice = 'no se pudo acceder a openrouter, usando el fallback de Gemini';
      } else if (openRouterFailed) {
        subQueries = [{ titulo: 'Consulta principal', pregunta: question }];
      }
    } else if (process.env.GEMINI_API_KEY) {
      subQueries = await planComplexQuery({
        userQuestion: question,
        generateCompletion: (msgs, temp) => callGemini(msgs, temp, 15000),
      });
      proveedor = 'Gemini';
    } else {
      subQueries = [{ titulo: 'Consulta principal', pregunta: question }];
    }

    return NextResponse.json(
      {
        subQueries,
        proveedor,
        modeloUsadoId: proveedor === 'OpenRouter' ? DEFAULT_MODEL : GEMINI_MODEL,
        ...(fallbackNotice ? { fallbackNotice } : {}),
      },
      {
        headers: {
          'Cache-Control': 'no-store, max-age=0',
        },
      }
    );
  } catch (error: any) {
    console.error('Error en API /api/ai/plan:', error);
    return NextResponse.json(
      {
        subQueries: [],
        error: error.message || 'Error al planificar la consulta.',
      },
      { status: 500 }
    );
  }
}
