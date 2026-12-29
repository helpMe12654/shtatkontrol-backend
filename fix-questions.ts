import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

// Правила: если в тексте есть ключевое слово — ставим профессию
const RULES: { keywords: string[]; profession: string }[] = [
  {
    keywords: ['касс', 'чек', 'сдач', 'оплат', 'терминал', 'купюр'],
    profession: 'официант',
  },
  {
    keywords: ['доставк', 'курьер', 'адрес', 'подъезд', 'термосумк', 'самокат'],
    profession: 'курьер',
  },
  {
    keywords: ['бар', 'коктейл', 'лёд', 'шейкер', 'пиво', 'алкогол'],
    profession: 'бармен',
  },
  {
    keywords: ['кухн', 'нож', 'доск', 'плит', 'прожарк', 'духовк', 'мяс', 'рыб', 'овощ'],
    profession: 'повар',
  },
  {
    keywords: ['хостес', 'брон', 'рассадк', 'встреч', 'проводить за стол'],
    profession: 'хостес',
  },
  {
    keywords: ['управляющ', 'менеджер', 'персонал', 'смен', 'обучен', 'конфликт'],
    profession: 'управляющий',
  },
  {
    keywords: ['поднос', 'стол', 'гост', 'меню', 'счёт', 'прибор', 'обслуж'],
    profession: 'официант',
  },
];

async function main() {
  console.log('🔍 Ищем общие вопросы для переназначения...');

  const questions = await prisma.question.findMany({
    where: { profession: 'general' },
  });

  console.log(`Найдено ${questions.length} общих вопросов.`);

  let updated = 0;
  let skipped = 0;

  for (const q of questions) {
    const text = q.text.toLowerCase();
    let matched = false;

    for (const rule of RULES) {
      for (const kw of rule.keywords) {
        if (text.includes(kw)) {
          await prisma.question.update({
            where: { id: q.id },
            data: { profession: rule.profession },
          });
          console.log(`✅ [${q.number}] "${q.text}" → ${rule.profession}`);
          updated++;
          matched = true;
          break;
        }
      }
      if (matched) break;
    }

    if (!matched) {
      skipped++;
    }
  }

  console.log(`\n🎉 Готово!`);
  console.log(`Обновлено: ${updated}`);
  console.log(`Осталось общими: ${skipped}`);
}

main()
  .catch(e => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });