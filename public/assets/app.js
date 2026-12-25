const MAX_CHARS = 50000;
const REQUEST_TIMEOUT = 70000; // чуть больше, чем сервер ждёт ответа модели

const $ = (id) => document.getElementById(id);
const form = $('form');
const input = $('text');
const output = $('output');

let lastResult = null;
let isLoading = false;

form.addEventListener('submit', (event) => {
  event.preventDefault();
  run();
});
$('retry').addEventListener('click', run);
$('copy').addEventListener('click', copyResult);
$('talk').addEventListener('click', switchTalk);
$('start').addEventListener('click', (event) => {
  event.preventDefault();
  $('app').scrollIntoView();
  input.focus({ preventScroll: true });
});
input.addEventListener('input', () => {
  updateCounter();
  showFieldError('');
});
updateCounter(); // браузер мог восстановить текст после обновления страницы

async function run() {
  if (isLoading) return;

  const text = input.value.trim();
  const problem = validate(text);
  if (problem) {
    showFieldError(problem);
    input.focus();
    return; // запрос на сервер не уходит
  }

  showFieldError('');
  setLoading(true);
  try {
    lastResult = await requestSummary(text);
    renderResult(lastResult);
    output.dataset.state = 'result';
  } catch (error) {
    $('error-message').textContent = error.message;
    output.dataset.state = 'error';
  } finally {
    setLoading(false);
  }
}

function validate(text) {
  if (!text) return 'Вставьте текст встречи: поле пустое.';
  if (countChars(text) > MAX_CHARS) return 'Текст длиннее 50 000 символов. Сократите его или обработайте по частям.';
  return '';
}

async function requestSummary(text) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);

  try {
    const response = await fetch('/api/summarize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: controller.signal,
    });
    if (response.status === 429) {
      throw new UserError('Слишком много запросов подряд. Подождите минуту и повторите.');
    }
    // Хостинг при сбое может вернуть HTML вместо JSON
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      throw new UserError(data?.error || 'На сервере произошла ошибка. Повторите запрос чуть позже.');
    }
    return data;
  } catch (error) {
    if (error instanceof UserError) throw error;
    if (controller.signal.aborted) {
      throw new UserError('Сервер не ответил вовремя. Повторите запрос.');
    }
    throw new UserError('Нет связи с сервером. Проверьте интернет и повторите запрос.');
  } finally {
    clearTimeout(timer);
  }
}

/** Ошибка, текст которой можно показать пользователю. */
class UserError extends Error {}

function renderResult({ summary, tasks }) {
  $('summary').textContent = summary;
  $('tasks').replaceChildren(...tasks.map(createTaskItem));
  $('tasks').hidden = tasks.length === 0;
  $('task-columns').hidden = tasks.length === 0;
  $('task-count').textContent = tasks.length || '';
  $('no-tasks').hidden = tasks.length > 0;
}

// textContent, а не innerHTML: ответ модели не должен попасть в страницу как разметка
function createTaskItem({ title, assignee, deadline }) {
  const item = document.createElement('li');
  item.append(
    createSpan(assignee ? 'who' : 'who unknown', assignee || 'Не назначен'),
    createSpan('what', capitalize(title)),
    createSpan(deadline ? 'when' : 'when unknown', deadline || 'Не назван'),
  );
  return item;
}

function createSpan(className, text) {
  const span = document.createElement('span');
  span.className = className;
  span.textContent = text;
  return span;
}

function setLoading(value) {
  isLoading = value;
  $('submit').disabled = value;
  $('submit').textContent = value ? 'Собираем…' : 'Собрать итоги';
  if (value) output.dataset.state = 'loading';
  // Результат находится под полем ввода, поэтому показываем его
  output.scrollIntoView({ block: 'nearest' });
}

/** Пример во вступлении: весь разговор или только договорённости. */
function switchTalk(event) {
  const button = event.target.closest('button');
  if (!button) return;
  const talk = $('talk');
  talk.dataset.view = button.dataset.view;
  for (const item of talk.querySelectorAll('button')) {
    item.setAttribute('aria-pressed', String(item === button));
  }
}

function showFieldError(message) {
  $('text-error').textContent = message;
  input.setAttribute('aria-invalid', String(Boolean(message)));
}

function updateCounter() {
  const length = countChars(input.value.trim());
  $('counter').textContent = `${length.toLocaleString('ru-RU')} из 50 000`;
  $('counter').classList.toggle('over', length > MAX_CHARS);
}

/** Считает символы так же, как mb_strlen на сервере: эмодзи — один символ, а не два. */
function countChars(text) {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

async function copyResult() {
  const button = $('copy');
  const copied = await writeToClipboard(formatResult(lastResult));
  button.textContent = copied ? 'Скопировано' : 'Не удалось скопировать';
  setTimeout(() => { button.textContent = 'Скопировать результат'; }, 2000);
}

function formatResult({ summary, tasks }) {
  const lines = tasks.map(({ title, assignee, deadline }) => {
    const text = assignee ? `${assignee} — ${title}` : `${capitalize(title)} (ответственный не назван)`;
    return `• ${text}${deadline ? `, срок: ${deadline}` : ''}`;
  });
  return [
    'Резюме встречи', summary, '',
    'Задачи', ...(lines.length ? lines : ['На встрече не обсуждали задачи.']),
  ].join('\n');
}

async function writeToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // На сайте без HTTPS современный способ недоступен
    const area = document.createElement('textarea');
    area.value = text;
    area.style.cssText = 'position:fixed;opacity:0';
    document.body.append(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  }
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
