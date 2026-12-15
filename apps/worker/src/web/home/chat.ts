import {
  type HomeContent,
  type Locale,
  link,
  localPath,
  type Section,
  snowfallRankingPath,
  translator,
} from '../model';
import { anchor, escapeHtml } from '../render/html';
import { icon } from '../render/icons';
import { renderSectionHeading } from './heading';

type ChatDemo = HomeContent['chat'];

export function homeChatContent(lang: Locale): ChatDemo {
  const t = translator(lang);
  return {
    label: 'USE CASES',
    headline: ['Ask your AI agent,', 'or let it', 'tell you first.'],
    descriptionPhrases:
      lang === 'ja'
        ? [
            '聞けばすぐに答え、',
            'スケジュール実行を設定すれば、',
            'AI エージェントのほうから',
            '新雪を教えてくれます。',
          ]
        : ['Ask anytime, or schedule a task and your AI agent will tell you about fresh snow first.'],
    scenes: [
      {
        title: t('中部の新雪ランキングと白馬の積雪深', 'Fresh snow in Chubu and snow depth in Hakuba'),
        turns: [
          {
            question: t(
              '今日はパウダーを狙いたい。中部エリアで新雪がいちばん多かったのはどこ？',
              'Looking for powder today. Where in Chubu got the most fresh snow?',
            ),
            answer: t(
              '白馬です。朝7時までの24時間で65cm降りました。中部の上位5地点はこちらです。',
              'Hakuba leads with 65 cm in the 24 hours to 7 am JST. Here are the top five stations in Chubu.',
            ),
            ranking: [
              { label: t('白馬', 'Hakuba'), cm: 65 },
              { label: t('津南', 'Tsunan'), cm: 58 },
              { label: t('野沢温泉', 'Nozawa Onsen'), cm: 54 },
              { label: t('小谷', 'Otari'), cm: 47 },
              { label: t('守門', 'Sumon'), cm: 42 },
            ],
          },
          {
            question: t('それ以前に降った雪は残ってる？', 'Is there any snow left on the ground, though?'),
            answer: t(
              'はい。白馬観測所では昨日の朝7時にすでに120cmの積雪があり、今朝7時の積雪深は172cmです。',
              'Yes. Hakuba station already had 120 cm on the ground at 7 am yesterday. By 7 am this morning the snow depth was 172 cm.',
            ),
          },
        ],
        link: link(
          t('白馬の最新の積雪深・降雪量', 'Latest snow depth and snowfall in Hakuba'),
          localPath('/stations/48141', lang),
        ),
      },
      {
        title: t('毎朝の全国新雪レポート', 'Daily nationwide snow report'),
        turns: [
          {
            schedule: t('スケジュール実行 · 毎朝 6:00', 'Scheduled task · 6:00 am daily'),
            answer: t(
              '全国新雪レポートです。朝6時までの24時間で、北海道の北部を中心に10cmを超える雪が降りました。上位3地点はこちらです。',
              'Here is your nationwide snow report. In the 24 hours to 6 am JST, over 10 cm fell, mostly in northern Hokkaido. Here are the top three stations.',
            ),
            ranking: [
              { label: t('声問', 'Koetoi'), cm: 23 },
              { label: t('浜鬼志別', 'Hamaonishibetsu'), cm: 18 },
              { label: t('石狩沼田', 'Ishikarinumata'), cm: 15 },
            ],
          },
          {
            // A positive rolling total shows that snow fell during the period, not that it is still falling.
            question: t(
              '札幌の近くで、直近6時間に降ったところは？',
              'Where near Sapporo has it snowed in the last six hours?',
            ),
            answer: t(
              '小金湯（札幌市南区・標高230m）で4cm降りました。積雪深は41cmです。',
              'Koganeyu in Sapporo’s Minami Ward (230 m) got 4 cm, and the snow is 41 cm deep.',
            ),
          },
        ],
        link: link(
          t('小金湯の最新の積雪深・降雪量', 'Latest snow depth and snowfall at Koganeyu'),
          localPath('/stations/14191', lang),
        ),
      },
      {
        title: t('長野県の6時間降雪量ランキング', 'Six-hour snowfall ranking for Nagano'),
        turns: [
          {
            question: t(
              '白馬と野沢温泉、夜中から今朝にかけて多く降ったのはどっち？',
              'Which got more snow overnight, Hakuba or Nozawa Onsen?',
            ),
            answer: t(
              '野沢温泉です。午前1時から7時までに34cm降りました。同じ6時間で白馬は27cmです。',
              'Nozawa Onsen got 34 cm between 1 and 7 am JST. Hakuba got 27 cm in those same six hours.',
            ),
          },
          {
            question: t('長野県のほかの場所はどう？', 'How about the rest of Nagano?'),
            answer: t(
              '小谷でも21cm降りました。朝7時までの6時間降雪量で並べると、県内の上位3地点はこの順です。',
              'Otari picked up 21 cm, too. Here are the top three stations in Nagano for the six hours to 7 am.',
            ),
            ranking: [
              { label: t('野沢温泉', 'Nozawa Onsen'), cm: 34 },
              { label: t('白馬', 'Hakuba'), cm: 27 },
              { label: t('小谷', 'Otari'), cm: 21 },
            ],
          },
        ],
        link: link(
          t('長野県の最新6時間降雪量ランキング', 'Latest 6-hour snowfall ranking for Nagano'),
          localPath(snowfallRankingPath(6, 'nagano'), lang),
        ),
      },
      {
        title: t('倶知安の時間ごとの降雪量', 'Hourly snowfall in Kutchan'),
        turns: [
          {
            question: t('倶知安は一晩でどれくらい降った？', 'How much fresh snow did Kutchan get overnight?'),
            answer: t(
              '昨夜7時から今朝7時までの12時間で、倶知安観測所には42cm降りました。',
              'Kutchan station got 42 cm in the 12 hours from 7 pm to 7 am JST.',
            ),
          },
          {
            question: t('その中で、いちばん降ったのは何時ごろ？', 'Which hour had the heaviest snowfall?'),
            answer: t(
              '明け方の4時から5時です。その1時間だけで10cm降りました。降雪量が多かった3つの時間帯を並べます。',
              'Between 4 and 5 am, when 10 cm fell in just one hour. These were the three snowiest hours overnight.',
            ),
            ranking: [
              { label: t('午前4時〜5時', '4–5 am'), cm: 10 },
              { label: t('午前5時〜6時', '5–6 am'), cm: 8 },
              { label: t('午前3時〜4時', '3–4 am'), cm: 7 },
            ],
          },
        ],
        link: link(
          t('倶知安の直近の時間別観測', 'Recent hourly observations for Kutchan'),
          localPath('/stations/16217/hourly', lang),
        ),
      },
      {
        title: t(
          '東北の新雪ランキングと八甲田山麓の積雪深',
          'Fresh snow in Tohoku and snow depth near the Hakkoda Mountains',
        ),
        turns: [
          {
            question: t(
              '東北では、昨日の朝からいちばん雪が降ったのはどこ？',
              'Where in Tohoku got the most snow since yesterday morning?',
            ),
            answer: t(
              '青森県の酸ケ湯です。朝7時までの24時間で72cm降りました。東北の上位3地点はこちらです。',
              'Sukayu in Aomori led with 72 cm in the 24 hours to 7 am JST. Here are the top three stations in Tohoku.',
            ),
            ranking: [
              { label: t('酸ケ湯', 'Sukayu'), cm: 72 },
              { label: t('肘折', 'Hijiori'), cm: 64 },
              { label: t('大井沢', 'Oisawa'), cm: 53 },
            ],
          },
          {
            question: t('八甲田の近くで、積雪の深さも分かる？', 'How deep is the snow near the Hakkoda Mountains?'),
            answer: t(
              '酸ケ湯は八甲田山麓にある標高890mの観測所です。朝7時には、新雪を含めて318cmの積雪がありました。',
              'Sukayu station sits at 890 m in the Hakkoda foothills. At 7 am the snow on the ground there was 318 cm deep, including the fresh snow.',
            ),
          },
        ],
        link: link(
          t('酸ケ湯の最新の積雪深・降雪量', 'Latest snow depth and snowfall at Sukayu'),
          localPath('/stations/31482', lang),
        ),
      },
    ],
  };
}

export function homeChatSections(chat: ChatDemo, lang: Locale): Section[] {
  const t = translator(lang);
  const user = t('あなた', 'You');
  return [
    {
      heading: chat.label,
      paragraphs: [
        chat.headline.join(' '),
        chat.descriptionPhrases.join(''),
        t('会話例の観測値はサンプルです。', 'These conversations use sample snow readings.'),
      ],
    },
    ...chat.scenes.map((scene) => ({
      heading: scene.title,
      headingLevel: 3 as const,
      paragraphs: scene.turns.flatMap((turn, i) => [
        'question' in turn ? user + ' · ' + (i === 0 ? '@Powdercrawl ' : '') + turn.question : turn.schedule,
        'AI · ' + turn.answer,
        ...(turn.ranking ?? []).map((row, rank) => rank + 1 + '. ' + row.label + ' — ' + row.cm + ' cm'),
      ]),
      links: [scene.link],
    })),
  ];
}

export function renderHomeChat(chat: ChatDemo, lang: Locale) {
  const t = translator(lang);
  const pause = t('一時停止', 'Pause');
  const scenes = chat.scenes
    .map((scene) => {
      const turns = scene.turns
        .map(
          (turn, i) => `<div class="chat-turn" data-chat-turn>
      ${
        'question' in turn
          ? `<p class="chat-question" data-chat-question><span class="visually-hidden">${t('あなた', 'You')} · </span>${i === 0 ? '<strong>@Powdercrawl</strong> ' : ''}<span data-chat-prompt>${escapeHtml(turn.question)}</span></p>`
          : `<p class="chat-schedule" data-chat-schedule>${icon('clock')}${escapeHtml(turn.schedule)}</p>`
      }
      <div class="chat-reply">
        <div class="chat-pending" data-chat-pending hidden aria-hidden="true"><img src="/powdercrawl-icon.png" alt="" width="22" height="22">${t('Powdercrawl に問い合わせ中...', 'Checking with Powdercrawl...')}</div>
        <div class="chat-answer" data-chat-answer>
          <p><span class="visually-hidden">AI · </span>${escapeHtml(turn.answer)}</p>
          ${
            turn.ranking
              ? '<ol class="chat-ranking">' +
                turn.ranking
                  .map((row) => '<li><span>' + escapeHtml(row.label) + '</span><b>' + row.cm + ' cm</b></li>')
                  .join('') +
                '</ol>'
              : ''
          }
          ${i === scene.turns.length - 1 ? anchor(scene.link) : ''}
        </div>
      </div>
    </div>`,
        )
        .join('');
      return `<article data-chat-scene aria-label="${escapeHtml(scene.title)}">${turns}</article>`;
    })
    .join('');
  return `<section class="chat-stage" id="chat-title" aria-labelledby="chat-heading" aria-describedby="chat-sample">
    ${renderSectionHeading('chat-heading', chat)}
    <p class="wrap-phrases">${chat.descriptionPhrases.map((phrase) => `<span>${escapeHtml(phrase)}</span>`).join('')}</p>
    <div data-chat-demo>
      <div class="chat-window">
        <div class="chat-transcript"><div class="chat-scenes" data-nosnippet>${scenes}</div></div>
        <div class="chat-composer" data-chat-composer hidden aria-hidden="true">
          ${icon('add')}
          <div class="chat-draft" data-placeholder="${t('AI に聞く', 'Ask AI')}"><span class="chat-draft-value"><strong data-chat-draft-mention></strong><span data-chat-draft-text></span></span></div>
          <span class="chat-mic">${icon('mic')}</span>
          <span class="chat-submit">${icon('voice')}${icon('send')}</span>
        </div>
      </div>
      <div class="sample-controls">
        <small class="sample-label" id="chat-sample" lang="en">SAMPLE DATA</small>
        <button type="button" data-chat-pause hidden data-pause-label="${pause}" data-resume-label="${t('再開', 'Resume')}" aria-label="${pause}" title="${pause}">${icon('pause')}${icon('play')}</button>
      </div>
    </div>
  </section>`;
}
