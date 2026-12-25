// Принимает текст встречи, обращается к языковой модели и возвращает
// { "summary": string, "tasks": [{ "title", "assignee", "deadline" }] }
// либо { "error": string } с подходящим HTTP-кодом.

import { PROMPT } from '../lib/prompt.mjs';

const MAX_CHARS = 50000;
const MODEL_TIMEOUT = 55000; // Netlify останавливает функцию через 60 секунд

export const config = {
  path: '/api/summarize',
  // Не больше 10 запросов в минуту с одного IP, чтобы посторонние не потратили квоту
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};

/** Ошибка, текст которой можно показать пользователю. */
class UserError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export default async (request) => {
  try {
    if (request.method !== 'POST') {
      throw new UserError(405, 'Этот адрес принимает только POST-запросы.');
    }
    if (!process.env.OPPER_API_KEY) {
      throw new UserError(500, 'Приложение ещё не настроено: на сервере не указан ключ API.');
    }
    const text = await readMeetingText(request);
    const answer = await askModel(text);
    return respond(200, parseAnswer(answer));
  } catch (error) {
    if (error instanceof UserError) return respond(error.status, { error: error.message });
    console.error('Непредвиденная ошибка:', error);
    return respond(500, { error: 'На сервере произошла ошибка. Повторите запрос чуть позже.' });
  }
};

/** Проверяет запрос и возвращает текст встречи. */
async function readMeetingText(request) {
  const body = await request.json().catch(() => null);
  const text = cleanString(body?.text);
  if (!text) throw new UserError(422, 'Вставьте текст встречи.');
  if ([...text].length > MAX_CHARS) {
    throw new UserError(413, 'Текст длиннее 50 000 символов. Сократите его или обработайте по частям.');
  }
  return text;
}

/** Отправляет текст модели и возвращает её ответ строкой. */
async function askModel(text) {
  const url = process.env.MODEL_API_URL || 'https://api.opper.ai/v3/compat/chat/completions';
  let status;
  let raw;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.OPPER_API_KEY}`,
      },
      body: JSON.stringify({
        model: process.env.MODEL || 'gemini/gemma-4-31b',
        messages: [
          { role: 'system', content: PROMPT },
          { role: 'user', content: text },
        ],
        response_format: { type: 'json_object' },
        temperature: 0,
        max_tokens: 8000,
      }),
      signal: AbortSignal.timeout(MODEL_TIMEOUT),
    });
    status = response.status;
    raw = await response.text();
  } catch (error) {
    if (error.name === 'TimeoutError') {
      throw new UserError(504, 'Обработка заняла слишком много времени. Повторите запрос или сократите текст.');
    }
    console.error('Нет связи с сервисом модели:', error);
    throw new UserError(502, 'Не удалось связаться с сервисом обработки. Повторите запрос чуть позже.');
  }

  if (status !== 200) {
    // Подробности нужны владельцу сайта, а не посетителю: они видны в журнале функции
    console.error(`Ошибка модели, HTTP ${status}:`, raw.slice(0, 500));
    if (status === 429 || status === 503) {
      throw new UserError(503, 'Сервис обработки сейчас перегружен. Повторите запрос через минуту.');
    }
    throw new UserError(502, 'Не удалось связаться с сервисом обработки. Повторите запрос чуть позже.');
  }

  const choice = parseJson(raw)?.choices?.[0];
  if (!choice) {
    // Сервис-посредник может вернуть ошибку поставщика модели с кодом 200
    console.error('В ответе нет результата:', raw.slice(0, 500));
    throw new UserError(502, 'Сервис обработки не вернул результат. Повторите запрос чуть позже.');
  }
  if (choice.finish_reason === 'length') {
    throw new UserError(502, 'Итоги получились слишком длинными. Разделите текст на части.');
  }
  return String(choice.message?.content ?? '');
}

/** Модель может ошибиться в формате, поэтому каждое поле проверяется перед отправкой в браузер. */
function parseAnswer(answer) {
  // Некоторые модели оборачивают JSON в блок кода ```json … ```
  const data = parseJson(answer.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ''));
  const summary = cleanString(data?.summary);
  const tasks = Array.isArray(data?.tasks)
    ? data.tasks.map((task) => ({
        title: cleanString(task?.title),
        assignee: cleanString(task?.assignee),
        deadline: cleanString(task?.deadline),
      }))
    : null;

  if (!summary || !tasks || tasks.some((task) => !task.title)) {
    console.error('Неожиданный формат ответа модели');
    throw new UserError(502, 'Не удалось разобрать ответ сервиса. Повторите запрос.');
  }
  return { summary, tasks };
}

/** Непустая строка или null. */
function cleanString(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '' || text === 'null' ? null : text;
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function respond(status, data) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}
