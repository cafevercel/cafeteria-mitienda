import { AVAILABLE_MODELS, DEFAULT_MODEL, ModelOption } from './models';
import {
  runAiSqlPipeline,
  executeAiSqlStage,
  SqlStageResult,
  AiQueryResult,
  ChatCompletionMessage,
  CompletionStage,
} from './query-pipeline';

export { AVAILABLE_MODELS, DEFAULT_MODEL };
export type { ModelOption };

export async function callOpenRouter(
  messages: ChatCompletionMessage[],
  model: string = DEFAULT_MODEL,
  temperature: number = 0.1,
  stage?: CompletionStage,
  timeoutMs?: number
): Promise<string> {
  const apiKey = process.env.OPENROUTER_API_KEY || '';
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY_MISSING');
  }

  const requestBody: Record<string, unknown> = {
    model,
    messages,
    temperature,
  };

  if (model.toLowerCase().includes('nemotron')) {
    requestBody.reasoning = { enabled: false };
  }

  const effectiveTimeout = Math.max(3000, Math.min(timeoutMs ?? 10000, 15000));
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), effectiveTimeout);

  let response: Response;
  try {
    response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': process.env.NEXT_PUBLIC_APP_URL || 'https://mitienda-cuba.com',
        'X-Title': 'Mi Tienda Cafeteria POS',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error(`El modelo (${model}) tardó demasiado en responder (>${Math.round(effectiveTimeout / 1000)}s). Intenta con una pregunta más específica o cambia de modelo.`);
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok || data.error) {
    const errorMsg = data.error?.message || response.statusText;
    const errorCode = data.error?.code || response.status;

    if (errorCode === 402 || errorMsg.includes('credits') || errorMsg.includes('Insufficient credits')) {
      throw new Error(
        `CRÉDITOS_INSUFICIENTES: El modelo seleccionado (${model}) requiere saldo en OpenRouter. Puedes cambiar al modelo Estándar (sin costo) o recargar créditos en openrouter.ai/settings/credits.`
      );
    }

    if (errorCode === 401 || errorMsg.includes('Unauthorized') || errorMsg.includes('User key not found')) {
      throw new Error('CLAVE_INVÁLIDA: La clave OPENROUTER_API_KEY no es válida.');
    }

    throw new Error(`OpenRouter (${model}): ${errorMsg}`);
  }

  return data.choices?.[0]?.message?.content || '';
}

export async function executeSqlStageOpenRouter(
  userQuestion: string,
  modelId: string = DEFAULT_MODEL,
  history: ChatCompletionMessage[] = [],
  deadlineMs?: number
): Promise<SqlStageResult> {
  const selectedModel = modelId || DEFAULT_MODEL;

  return executeAiSqlStage({
    userQuestion,
    providerLabel: `OpenRouter (${selectedModel})`,
    history,
    deadlineMs,
    generateCompletion: (messages, temperature, stage, timeoutMs) =>
      callOpenRouter(messages, selectedModel, temperature, stage, timeoutMs),
  });
}

export async function* streamOpenRouter(
  messages: ChatCompletionMessage[],
  model: string = DEFAULT_MODEL,
  temperature: number = 0.3,
  timeoutMs: number = 45000
): AsyncGenerator<string, void, unknown> {
  const apiKey = process.env.OPENROUTER_API_KEY || '';
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY_MISSING');
  }

  const requestBody: Record<string, unknown> = {
    model,
    messages,
    temperature,
    stream: true,
  };

  if (model.toLowerCase().includes('nemotron')) {
    requestBody.reasoning = { enabled: false };
  }

  const controller = new AbortController();
  // Timeout para conexión inicial / primer byte (si falla, permite fallback rápido a Gemini)
  let timeoutId = setTimeout(() => controller.abort(), Math.min(timeoutMs, 15000));

  let response: Response;
  try {
    response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': process.env.NEXT_PUBLIC_APP_URL || 'https://mitienda-cuba.com',
        'X-Title': 'Mi Tienda Cafeteria POS',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err?.name === 'AbortError') {
      throw new Error(`El modelo (${model}) tardó demasiado en iniciar la respuesta.`);
    }
    throw err;
  }

  if (!response.ok || !response.body) {
    clearTimeout(timeoutId);
    const data = await response.json().catch(() => ({}));
    const errorMsg = data.error?.message || response.statusText;
    const errorCode = data.error?.code || response.status;

    if (errorCode === 402 || errorMsg.includes('credits') || errorMsg.includes('Insufficient credits')) {
      throw new Error(
        `CRÉDITOS_INSUFICIENTES: El modelo seleccionado (${model}) requiere saldo en OpenRouter. Puedes cambiar al modelo Estándar (sin costo) o recargar créditos en openrouter.ai/settings/credits.`
      );
    }

    if (errorCode === 401 || errorMsg.includes('Unauthorized') || errorMsg.includes('User key not found')) {
      throw new Error('CLAVE_INVÁLIDA: La clave OPENROUTER_API_KEY no es válida.');
    }

    throw new Error(`OpenRouter (${model}): ${errorMsg}`);
  }

  // Conexión establecida: cambiar a timeout por inactividad entre chunks (18s)
  clearTimeout(timeoutId);
  const resetInactivityTimeout = () => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => controller.abort(), 18000);
  };
  resetInactivityTimeout();

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      resetInactivityTimeout();

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') return;

        try {
          const parsed = JSON.parse(payload);
          if (parsed.error) {
            throw new Error(parsed.error.message || `OpenRouter (${model}) error en stream`);
          }
          const delta = parsed.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta.length > 0) {
            yield delta;
          }
        } catch (parseErr: any) {
          if (parseErr?.message && !parseErr.message.includes('JSON')) {
            throw parseErr;
          }
        }
      }
    }
  } finally {
    clearTimeout(timeoutId);
    reader.releaseLock();
  }
}

export async function processBusinessQueryOpenRouter(
  userQuestion: string,
  modelId: string = DEFAULT_MODEL,
  history: ChatCompletionMessage[] = [],
  deadlineMs?: number
): Promise<AiQueryResult> {
  const selectedModel = modelId || DEFAULT_MODEL;

  return runAiSqlPipeline({
    userQuestion,
    providerLabel: `OpenRouter (${selectedModel})`,
    history,
    deadlineMs,
    generateCompletion: (messages, temperature, stage, timeoutMs) =>
      callOpenRouter(messages, selectedModel, temperature, stage, timeoutMs),
  });
}
