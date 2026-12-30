import fastify from 'fastify';
import cors from '@fastify/cors';
import { PrismaClient } from '@prisma/client';
import crypto from 'crypto';
import { startBot } from './bot';

const app = fastify({ logger: true });
const prisma = new PrismaClient();

const MANAGER_PASSWORD = '11111';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '22222';
const ADMIN_TELEGRAM_ID = process.env.ADMIN_TELEGRAM_ID || '1226663482';

const CATEGORIES = ['Сервис', 'Санитария', 'Безопасность', 'Стандарты', 'Культура'];
const PROFESSIONS = ['general', 'официант', 'повар', 'бармен', 'хостес', 'курьер', 'управляющий'];

// Честное перемешивание Фишера–Йетса
function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function start() {
  await app.register(cors, { origin: true });

  // Запуск Telegram-бота
  startBot();

  // ─── Отзывы ───
  app.post('/api/reviews', async (request: any, reply: any) => {
    const { rating, text, employeeName, telegramId } = request.body as {
      rating?: number;
      text?: string;
      employeeName?: string;
      telegramId?: string | null;
    };

    if (!rating || rating < 1 || rating > 5) {
      return reply.code(400).send({ error: 'Оценка от 1 до 5 обязательна' });
    }
    if (!employeeName) {
      return reply.code(400).send({ error: 'Имя обязательно' });
    }

    const tid = telegramId || null;
    const existing = tid ? await prisma.review.findUnique({ where: { telegramId: tid } }) : null;

    let review;
    if (existing) {
      review = await prisma.review.update({
        where: { id: existing.id },
        data: { rating, text: text || null, employeeName },
      });
    } else {
      review = await prisma.review.create({
        data: { rating, text: text || null, employeeName, telegramId: tid },
      });
    }

    // Уведомление в Telegram
    if (process.env.BOT_TOKEN) {
      const TelegramBot = require('node-telegram-bot-api');
      const tempBot = new TelegramBot(process.env.BOT_TOKEN);
      const action = existing ? 'Обновлён отзыв' : 'Новый отзыв';
      const stars = '⭐'.repeat(rating);
      const msg = `${action}!\n\n👤 ${employeeName}\n${stars}\n\n${text || '(без текста)'}`;
      tempBot.sendMessage(ADMIN_TELEGRAM_ID, msg).catch(() => {});
    }

    return review;
  });

  app.get('/api/reviews', async () => {
    return prisma.review.findMany({
      orderBy: { createdAt: 'desc' },
    });
  });

  app.delete('/api/reviews/:id', async (request: any) => {
    const { id } = request.params as { id: string };
    await prisma.review.delete({ where: { id } });
    return { ok: true };
  });

  // ─── Вопросы (БЕЗ isCorrect, с перемешиванием) ───
  app.get('/api/questions', async (request: any) => {
    const { profession, count } = request.query as {
      profession?: string;
      count?: string;
    };

    const limit = count ? parseInt(count, 10) : 9;
    const where = profession
      ? { profession: { in: ['general', profession] } }
      : {};

    const all = await prisma.question.findMany({
      where,
      include: {
        options: { select: { id: true, text: true } },
      },
    });

    const picked = shuffle(all).slice(0, limit);

    return picked.map(q => ({
      id: q.id,
      text: q.text,
      category: q.category,
      options: shuffle(q.options),
    }));
  });

  // ─── Проверка одного ответа (подсветка без утечки) ───
  app.post('/api/check-answer', async (request: any, reply: any) => {
    const { questionId, selectedOptionId } = request.body as {
      questionId?: string;
      selectedOptionId?: string | null;
    };

    if (!questionId) {
      return reply.code(400).send({ error: 'questionId обязателен' });
    }

    const options = await prisma.option.findMany({
      where: { questionId },
    });

    const correct = options.find(o => o.isCorrect);
    if (!correct) {
      return reply.code(404).send({ error: 'У вопроса нет правильного ответа' });
    }

    const selected = selectedOptionId
      ? options.find(o => o.id === selectedOptionId) || null
      : null;

    return {
      isCorrect: !!(selected && selected.id === correct.id),
      correctOptionId: correct.id,
      correctText: correct.text,
    };
  });

  // ─── Поиск вопроса по номеру ───
  app.get('/api/questions/number/:number', async (request: any, reply: any) => {
    const { number } = request.params as { number: string };
    const num = parseInt(number, 10);

    if (isNaN(num)) {
      return reply.code(400).send({ error: 'Неверный номер' });
    }

    const question = await prisma.question.findUnique({
      where: { number: num },
      include: { options: true },
    });

    if (!question) {
      return reply.code(404).send({ error: 'Вопрос не найден' });
    }

    return question;
  });

  // ─── ВСЕ вопросы для админки (isCorrect нужен админу — оставлено) ───
  app.get('/api/admin/questions', async (request: any) => {
    const { profession } = request.query as { profession?: string };

    const where =
      profession && profession !== 'all' ? { profession } : {};

    return prisma.question.findMany({
      where,
      orderBy: { number: 'asc' },
      include: {
        options: {
          select: { id: true, text: true, isCorrect: true },
        },
      },
    });
  });

  // ─── Пароль руководителя ───
  app.post('/api/login-manager', async (request: any, reply: any) => {
    const { password } = request.body as { password?: string };

    if (!password) return reply.code(400).send({ error: 'Пароль не указан' });
    if (password === MANAGER_PASSWORD) return { ok: true };
    return reply.code(401).send({ ok: false, error: 'Неверный пароль' });
  });

  // ─── Пароль админа ───
  app.post('/api/login-admin', async (request: any, reply: any) => {
    const { password } = request.body as { password?: string };

    if (!password) return reply.code(400).send({ error: 'Пароль не указан' });
    if (password === ADMIN_PASSWORD) return { ok: true };
    return reply.code(401).send({ ok: false, error: 'Неверный пароль' });
  });

  // ─── Telegram initData ───
  app.post('/api/telegram-auth', async (request: any, reply: any) => {
    const { initData } = request.body as { initData?: string };

    if (!initData) {
      return reply.code(400).send({ ok: false, error: 'initData не передан' });
    }

    const BOT_TOKEN = process.env.BOT_TOKEN;
    if (!BOT_TOKEN) {
      return reply.code(500).send({ ok: false, error: 'BOT_TOKEN не настроен' });
    }

    const params = new URLSearchParams(initData);
    const hash = params.get('hash');

    if (!hash) return reply.code(401).send({ ok: false, error: 'Нет подписи' });
    if (!/^[0-9a-f]{64}$/i.test(hash)) {
      return reply.code(401).send({ ok: false, error: 'Неверный формат подписи' });
    }

    params.delete('hash');

    const dataCheckString = Array.from(params.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join('\n');

    const secretKey = crypto
      .createHmac('sha256', 'WebAppData')
      .update(BOT_TOKEN)
      .digest();

    const computedHash = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    const computedBuf = Buffer.from(computedHash, 'hex');
    const hashBuf = Buffer.from(hash, 'hex');

    if (
      computedBuf.length !== hashBuf.length ||
      !crypto.timingSafeEqual(computedBuf, hashBuf)
    ) {
      return reply.code(401).send({ ok: false, error: 'Подпись неверна' });
    }

    const userJson = params.get('user');
    if (!userJson) {
      return reply.code(400).send({ ok: false, error: 'Нет данных пользователя' });
    }

    let user: any;
    try {
      user = JSON.parse(userJson);
    } catch {
      return reply.code(400).send({ ok: false, error: 'Ошибка парсинга user' });
    }

    const firstName = user.first_name || '';
    const lastName = user.last_name || '';
    const username = user.username || '';
    const fullName = (firstName + ' ' + lastName).trim() || username || 'Сотрудник';

    return {
      ok: true,
      user: {
        id: user.id,
        name: fullName,
        username,
      },
    };
  });

  // ─── Создать вопрос ───
  app.post('/api/questions', async (request: any, reply: any) => {
    const { text, profession, category, options } = request.body as {
      text?: string;
      profession?: string;
      category?: string;
      options?: { text: string; isCorrect: boolean }[];
    };

    if (!text || !profession || !category || !options || options.length < 3) {
      return reply.code(400).send({ error: 'Заполнены не все поля' });
    }
    if (!PROFESSIONS.includes(profession)) {
      return reply.code(400).send({ error: 'Неверная профессия' });
    }
    if (!CATEGORIES.includes(category)) {
      return reply.code(400).send({ error: 'Неверная категория' });
    }
    if (options.filter(o => o.isCorrect).length !== 1) {
      return reply.code(400).send({ error: 'Должен быть ровно 1 правильный ответ' });
    }

    const maxQ = await prisma.question.findFirst({
      orderBy: { number: 'desc' },
      select: { number: true },
    });
    const nextNumber = (maxQ?.number || 0) + 1;

    const question = await prisma.question.create({
      data: {
        number: nextNumber,
        text,
        profession,
        category,
        options: { create: options },
      },
      include: {
        options: { select: { id: true, text: true, isCorrect: true } },
      },
    });

    return question;
  });

  // ─── Обновить вопрос ───
  app.put('/api/questions/:id', async (request: any, reply: any) => {
    const { id } = request.params as { id: string };
    const { text, profession, category, options } = request.body as {
      text?: string;
      profession?: string;
      category?: string;
      options?: { text: string; isCorrect: boolean }[];
    };

    if (!text || !profession || !category || !options || options.length < 3) {
      return reply.code(400).send({ error: 'Заполнены не все поля' });
    }
    if (!PROFESSIONS.includes(profession)) {
      return reply.code(400).send({ error: 'Неверная профессия' });
    }
    if (!CATEGORIES.includes(category)) {
      return reply.code(400).send({ error: 'Неверная категория' });
    }
    if (options.filter(o => o.isCorrect).length !== 1) {
      return reply.code(400).send({ error: 'Должен быть ровно 1 правильный ответ' });
    }

    await prisma.option.deleteMany({ where: { questionId: id } });

    const question = await prisma.question.update({
      where: { id },
      data: {
        text,
        profession,
        category,
        options: { create: options },
      },
      include: {
        options: { select: { id: true, text: true, isCorrect: true } },
      },
    });

    return question;
  });

  // ─── Смена правильного ответа ───
  app.patch('/api/questions/:id/correct', async (request: any, reply: any) => {
    const { id } = request.params as { id: string };
    const { optionId } = request.body as { optionId?: string };

    if (!optionId) return reply.code(400).send({ error: 'optionId обязателен' });

    const option = await prisma.option.findUnique({ where: { id: optionId } });
    if (!option || option.questionId !== id) {
      return reply.code(400).send({ error: 'Неверный вариант' });
    }

    await prisma.option.updateMany({
      where: { questionId: id },
      data: { isCorrect: false },
    });
    await prisma.option.update({
      where: { id: optionId },
      data: { isCorrect: true },
    });

    return { ok: true };
  });

  // ─── Удалить вопрос ───
  app.delete('/api/questions/:id', async (request: any) => {
    const { id } = request.params as { id: string };
    await prisma.question.delete({ where: { id } });
    return { ok: true };
  });

  // ─── Сохранить попытку (счёт считает СЕРВЕР) ───
  app.post('/api/attempts', async (request: any, reply: any) => {
    const { profession, employeeName, telegramId, answers } = request.body as {
      profession?: string;
      employeeName?: string;
      telegramId?: string;
      answers?: { questionId: string; selectedOptionId: string | null }[];
    };

    if (!Array.isArray(answers) || answers.length === 0) {
      return reply.code(400).send({ error: 'answers обязательны' });
    }

    const user = await prisma.user.upsert({
      where: { email: 'test@test.com' },
      update: {},
      create: { email: 'test@test.com', name: 'Тестовый Сотрудник' },
    });

    let score = 0;
    const rows: {
      questionId: string;
      questionNumber: number;
      questionText: string;
      selectedOptionId: string | null;
      selectedText: string | null;
      correctOptionId: string | null;
      correctText: string | null;
      isCorrect: boolean;
      order: number;
    }[] = [];

    for (let i = 0; i < answers.length; i++) {
      const a = answers[i];
      const q = await prisma.question.findUnique({
        where: { id: a.questionId },
        include: { options: true },
      });

      if (!q) continue;

      const correct = q.options.find(o => o.isCorrect) || null;
      const selected = a.selectedOptionId
        ? q.options.find(o => o.id === a.selectedOptionId) || null
        : null;
      const isCorrect = !!(selected && correct && selected.id === correct.id);

      if (isCorrect) score++;

      rows.push({
        questionId: q.id,
        questionNumber: q.number,
        questionText: q.text,
        selectedOptionId: selected ? selected.id : null,
        selectedText: selected ? selected.text : null,
        correctOptionId: correct ? correct.id : null,
        correctText: correct ? correct.text : null,
        isCorrect,
        order: i + 1,
      });
    }

    const total = rows.length;
    const percent = total === 0 ? 0 : Math.round((score / total) * 100);
    const passed = percent >= 66;

    const attempt = await prisma.attempt.create({
      data: {
        userId: user.id,
        score,
        total,
        passed,
        profession: profession || 'general',
        employeeName: employeeName || 'Сотрудник',
        telegramId: telegramId || null,
      },
    });

    for (const r of rows) {
      await prisma.attemptAnswer.create({
        data: { ...r, attemptId: attempt.id },
      });
    }

    return { ok: true, attemptId: attempt.id, score, total, percent, passed };
  });

  // ─── Статистика ───
  app.get('/api/stats', async (request: any) => {
    const { profession, employeeName, source } = request.query as {
      profession?: string;
      employeeName?: string;
      source?: string;
    };

    const where: any = {};
    if (profession && profession !== 'all') where.profession = profession;
    if (employeeName && employeeName !== 'all') where.employeeName = employeeName;

    if (source === 'telegram') where.telegramId = { not: null };
    else if (source === 'browser') where.telegramId = null;

    const total = await prisma.attempt.count({ where });
    const passed = await prisma.attempt.count({
      where: { ...where, passed: true },
    });

    return {
      total,
      passed,
      failed: total - passed,
      passRate: total === 0 ? 0 : Math.round((passed / total) * 100),
    };
  });

  // ─── Все попытки (с фильтрами) ───
  app.get('/api/attempts', async (request: any) => {
    const { profession, employeeName, source, limit } = request.query as {
      profession?: string;
      employeeName?: string;
      source?: string;
      limit?: string;
    };

    const where: any = {};
    if (profession && profession !== 'all') where.profession = profession;
    if (employeeName && employeeName !== 'all') where.employeeName = employeeName;

    if (source === 'telegram') where.telegramId = { not: null };
    else if (source === 'browser') where.telegramId = null;

    const take = limit ? parseInt(limit, 10) : 50;

    return prisma.attempt.findMany({
      where,
      take,
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { name: true, email: true } } },
    });
  });

  // ─── Детали попытки ───
  app.get('/api/attempts/:id', async (request: any, reply: any) => {
    const { id } = request.params as { id: string };

    const attempt = await prisma.attempt.findUnique({
      where: { id },
      include: {
        user: { select: { name: true, email: true } },
        answers: { orderBy: { order: 'asc' } },
      },
    });

    if (!attempt) {
      return reply.code(404).send({ error: 'Попытка не найдена' });
    }

    return attempt;
  });

  // ─── Мои попытки (по Telegram ID) ───
  app.get('/api/attempts/my/:telegramId', async (request: any) => {
    const { telegramId } = request.params as { telegramId: string };

    return prisma.attempt.findMany({
      where: { telegramId },
      orderBy: { createdAt: 'desc' },
    });
  });

  // ─── Удалить одну попытку ───
  app.delete('/api/attempts/:id', async (request: any) => {
    const { id } = request.params as { id: string };
    await prisma.attempt.delete({ where: { id } });
    return { ok: true };
  });

  // ─── Удалить ВСЕ попытки ───
  app.delete('/api/attempts', async () => {
    await prisma.attempt.deleteMany();
    return { ok: true };
  });

  // ─── Уникальные сотрудники ───
  app.get('/api/employees', async () => {
    const attempts = await prisma.attempt.findMany({
      select: { employeeName: true },
      distinct: ['employeeName'],
      orderBy: { employeeName: 'asc' },
    });

    return attempts
      .map(a => a.employeeName)
      .filter(name => name && name !== 'Сотрудник');
  });

  // ─── Рейтинг ───
  app.get('/api/rating', async () => {
    const attempts = await prisma.attempt.findMany({
      select: { employeeName: true, passed: true },
    });

    const byName: Record<string, { attempts: number; passed: number }> = {};

    for (const a of attempts) {
      if (!a.employeeName || a.employeeName === 'Сотрудник') continue;
      if (!byName[a.employeeName]) byName[a.employeeName] = { attempts: 0, passed: 0 };
      byName[a.employeeName].attempts += 1;
      if (a.passed) byName[a.employeeName].passed += 1;
    }

    const rating = Object.entries(byName).map(([name, data]) => ({
      name,
      attempts: data.attempts,
      passed: data.passed,
      successRate: Math.round((data.passed / data.attempts) * 100),
    }));

    rating.sort((a, b) => {
      if (b.successRate !== a.successRate) return b.successRate - a.successRate;
      return b.attempts - a.attempts;
    });

    return rating.slice(0, 10);
  });

  // ─── Health-check ───
  app.get('/', async () => {
    return { ok: true, service: 'shtatkontrol-backend' };
  });

  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

  app.get('/api/menu', async () => {
    const items = await prisma.menuItem.findMany({ where: { isActive: true } });
    return items;
  });
  
  // ================= ТРЕНАЖЁР ПО МЕНЮ =================

// Вопрос: все ингредиенты блюда + 2-3 ловушки, перемешаны.
// Ловушки берём из traps блюда И из ингредиентов других блюд,
// чтобы нельзя было угадывать «это из супа — значит верно».
app.get('/api/trainer/question', async () => {
  const items = await prisma.menuItem.findMany({ where: { isActive: true } });
  if (items.length === 0) {
    return { error: 'Меню пусто — запустите seed-menu.ts' };
  }

  const dish = items[Math.floor(Math.random() * items.length)];

  // Пул неверных вариантов: ловушки блюда + чужие ингредиенты
  const foreign = items
    .filter(i => i.id !== dish.id)
    .flatMap(i => i.ingredients as string[]);
  const pool = [...new Set([...(dish.traps as string[]), ...foreign])]
    .filter(i => !(dish.ingredients as string[]).includes(i));

  // Берём 2-3 ловушки
  const trapCount = Math.min(pool.length, 2 + Math.floor(Math.random() * 2));
  const traps = pool
    .sort(() => Math.random() - 0.5)
    .slice(0, trapCount);

  const options = [...(dish.ingredients as string[]), ...traps]
    .map(text => ({ text, sort: Math.random() }))
    .sort((a, b) => a.sort - b.sort)
    .map(o => o.text);

  return {
    questionId: dish.id,
    dish: dish.name,
    category: dish.category,
    photoUrl: dish.photoUrl, // пока null — фронт умеет без фото
    question: `Что входит в блюдо «${dish.name}»?`,
    options, // пометок о правильности НЕТ — иначе читер через DevTools
  };
});

// Проверка ответа: множество выбранного должно совпасть с составом блюда
app.post('/api/trainer/check', async (req, reply) => {
  const { questionId, selected } = req.body as {
    questionId: string;
    selected: string[];
  };

  const dish = await prisma.menuItem.findUnique({ where: { id: questionId } });
  if (!dish) return reply.code(404).send({ error: 'Блюдо не найдено' });

  const correct = dish.ingredients as string[];
  const selectedSet = new Set(selected ?? []);

  const missed = correct.filter(i => !selectedSet.has(i));   // забыли отметить
  const wrong = (selected ?? []).filter(i => !correct.includes(i)); // лишнее

  return {
    isCorrect: missed.length === 0 && wrong.length === 0,
    missed,   // что должно было войти, но не отмечено
    wrong,    // что отмечено зря
  };
});


  try {
    await app.listen(port, '0.0.0.0');
    console.log(`🍳 Кухня: http://localhost:${port}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

start();
