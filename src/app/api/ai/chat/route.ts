import { NextRequest, NextResponse } from 'next/server';
import jwt from 'jsonwebtoken';
import { processBusinessQueryOpenRouter, AVAILABLE_MODELS, DEFAULT_MODEL } from '@/lib/ai/openrouter';
import { processBusinessQuery, GEMINI_MODEL } from '@/lib/ai/gemini';
import { ChatCompletionMessage } from '@/lib/ai/query-pipeline';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key';

interface AuthPayload {
  id: number;
  nombre: string;
  rol: string;
}

function authenticateAdmin(request: NextRequest): { user?: AuthPayload; errorResponse?: NextResponse } {
  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return {
      errorResponse: NextResponse.json(
        { error: 'No autorizado. Se requiere iniciar sesión como administrador.' },
        { status: 401 }
      ),
    };
  }

  const token = authHeader.substring(7).trim();
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as AuthPayload;
    if (!decoded || !decoded.id || decoded.rol !== 'Almacen') {
      return {
        errorResponse: NextResponse.json(
          { error: 'Acceso denegado. Solo administradores de almacén pueden usar el asistente.' },
          { status: 403 }
        ),
      };
    }
    return { user: decoded };
  } catch {
    return {
      errorResponse: NextResponse.json(
        { error: 'Sesión inválida o expirada. Por favor, inicia sesión nuevamente.' },
        { status: 401 }
      ),
    };
  }
}

export async function GET(request: NextRequest) {
  const auth = authenticateAdmin(request);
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
  const auth = authenticateAdmin(request);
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

    if (process.env.OPENROUTER_API_KEY) {
      let openRouterFailed = false;
      try {
        resultado = await processBusinessQueryOpenRouter(
          mensaje.trim(),
          resolvedOpenRouterModel,
          validHistory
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

      if (openRouterFailed && process.env.GEMINI_API_KEY) {
        resultado = await processBusinessQuery(mensaje.trim(), validHistory);
        proveedor = 'Gemini';
        resultado = {
          ...resultado,
          respuesta: `no se pudo acceder a openrouter, usando el fallback de Gemini\n\n${resultado.respuesta}`,
        };
      } else if (openRouterFailed && !resultado) {
        throw new Error('No se pudo acceder a OpenRouter y GEMINI_API_KEY no está configurada.');
      }
    } else {
      resultado = await processBusinessQuery(mensaje.trim(), validHistory);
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
