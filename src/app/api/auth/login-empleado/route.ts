import { NextRequest } from 'next/server';
import { loginEmpleado } from '@/lib/loginEmpleado';

export function POST(request: NextRequest) {
  return loginEmpleado(request, false);
}
