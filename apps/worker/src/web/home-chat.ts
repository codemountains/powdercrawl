import { anchor, escapeHtml } from './html'
import { homeIcon } from './home-icons'
import { link, localPath, snowfallRankingPath, type HomeContent, type Locale, type Section } from './model'

type ChatDemo = HomeContent['chat']

export function homeChatContent(lang: Locale): ChatDemo {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  return {
    note: t('会話例 · 2026年12月3日18時（日本時間）の気象庁観測データ',
      'Example chats · JMA observations from December 3, 2026 at 6 pm JST'),
    scenes: [
      {
        title: t('白馬の降雪量と積雪深', 'Snowfall and snow depth in Hakuba'),
        turns: [
          {
            question: t('白馬、昨日からどれくらい降った？', 'How much snow has Hakuba had since yesterday?'),
            answer: t('白馬観測所では、18時までの24時間で0cmでした。', 'Hakuba station recorded 0 cm in the 24 hours up to 6 pm.'),
          },
          {
            question: t('じゃあ、前に降った雪は残ってる？', 'Is there any snow left on the ground, though?'),
            answer: t('白馬村北城の観測所では、18時の積雪深も0cmでした。', 'At the station in Hokujo, the snow depth was also 0 cm at 6 pm.'),
          },
        ],
        link: link(t('白馬の最新の積雪深・降雪量', 'Latest snow depth and snowfall in Hakuba'), localPath('/stations/48141', lang)),
      },
      {
        title: t('長野県の24時間降雪量', 'Comparing 24-hour snowfall across Nagano'),
        turns: [
          {
            question: t('白馬と野沢温泉、この24時間でどっちが降った？', 'Did Hakuba or Nozawa Onsen get more snow in the past 24 hours?'),
            answer: t('同じでした。18時までの24時間は、どちらの観測所も0cmです。', 'It was a tie. Both stations recorded 0 cm in the 24 hours up to 6 pm.'),
          },
          {
            question: t('そっか。長野県のほかの場所はどう？', 'How about the rest of Nagano?'),
            answer: t('県内13か所の観測所を見ても、この24時間はすべて0cmでした。', 'All 13 stations in Nagano recorded 0 cm over those same 24 hours.'),
          },
        ],
        link: link(t('長野県の最新24時間降雪量ランキング', 'Latest 24-hour snowfall ranking for Nagano'), localPath(snowfallRankingPath(24, 'nagano'), lang)),
      },
      {
        title: t('帯広の時間ごとの降雪量', 'Hourly snowfall in Obihiro'),
        turns: [
          {
            question: t('帯広はけっこう降ったって聞いたけど、どれくらい？', 'I heard Obihiro got a lot of snow. How much?'),
            answer: t('帯広観測所では、18時までの24時間で24cm降りました。', 'Obihiro station recorded 24 cm in the 24 hours up to 6 pm.'),
          },
          {
            question: t('夕方にも降ってたの？', 'Was it still coming down in the evening?'),
            answer: t('はい。17時から18時までの1時間で4cm降りました。', 'Yes. The station recorded 4 cm in the hour from 5 to 6 pm.'),
          },
        ],
        link: link(t('帯広の直近の時間別観測', 'Recent hourly observations for Obihiro'), localPath('/stations/20432/hourly', lang)),
      },
    ],
  }
}

export function homeChatSections(chat: ChatDemo, lang: Locale): Section[] {
  const user = lang === 'ja' ? 'あなた' : 'You'
  return [
    { heading: lang === 'ja' ? 'ChatGPTでの会話例' : 'Example ChatGPT conversations', paragraphs: [chat.note] },
    ...chat.scenes.map(scene => ({
      heading: scene.title, headingLevel: 3 as const,
      paragraphs: scene.turns.flatMap((turn, i) => [
        user + ' · ' + (i === 0 ? '@Powdercrawl ' : '') + turn.question,
        'AI · ' + turn.answer,
      ]),
      links: [scene.link],
    })),
  ]
}

export function renderHomeChat(chat: ChatDemo, lang: Locale) {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const pause = t('一時停止', 'Pause')
  const scenes = chat.scenes.map(scene => {
    const turns = scene.turns.map((turn, i) => `<div class="chat-turn" data-chat-turn>
      <p class="chat-question" data-chat-question><span class="visually-hidden">${t('あなた', 'You')} · </span>${i === 0 ? '<strong>@Powdercrawl</strong> ' : ''}<span data-chat-prompt>${escapeHtml(turn.question)}</span></p>
      <div class="chat-reply">
        <div class="chat-pending" data-chat-pending hidden aria-hidden="true"><img src="/powdercrawl-icon.png" alt="" width="22" height="22">${t('Powdercrawl に問い合わせ中...', 'Checking with Powdercrawl...')}</div>
        <div class="chat-answer" data-chat-answer>
          <p><span class="visually-hidden">AI · </span>${escapeHtml(turn.answer)}</p>
          ${i === scene.turns.length - 1 ? anchor(scene.link) : ''}
        </div>
      </div>
    </div>`).join('')
    return `<article data-chat-scene aria-label="${escapeHtml(scene.title)}">${turns}</article>`
  }).join('')
  return `<section class="chat-stage" id="chat-title" aria-label="${t('Powdercrawlでの会話例', 'Powdercrawl conversation examples')}">
    <p class="chat-note">${escapeHtml(chat.note)}</p>
    <div class="chat-window" data-chat-demo>
      <div class="chat-transcript"><div class="chat-scenes" data-nosnippet>${scenes}</div></div>
      <div class="chat-composer" data-chat-composer hidden aria-hidden="true">
        ${homeIcon('add')}
        <div class="chat-draft" data-placeholder="${t('AI に聞く', 'Ask AI')}"><span class="chat-draft-value"><strong data-chat-draft-mention></strong><span data-chat-draft-text></span></span></div>
        <span class="chat-mic">${homeIcon('mic')}</span>
        <span class="chat-submit">${homeIcon('voice')}${homeIcon('send')}</span>
      </div>
      <button type="button" data-chat-pause hidden data-pause-label="${pause}" data-resume-label="${t('再開', 'Resume')}" aria-label="${pause}" title="${pause}">${homeIcon('pause')}${homeIcon('play')}</button>
    </div>
  </section>`
}
