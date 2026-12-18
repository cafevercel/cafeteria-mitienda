import { NextRequest, NextResponse } from 'next/server';
import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key';

export interface AiAuthPayload {
  id: number;
  nombre: string;
  rol: string;
}

export function authenticateAiAdmin(request: NextRequest): {
  user?: AiAuthPayload;
  errorResponse?: NextResponse;
} {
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
    const decoded = jwt.verify(token, JWT_SECRET, { ignoreExpiration: true }) as AiAuthPayload;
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
