import { escapeHtml } from './html'
import { homeIcon } from './home-icons'
import type { HomeContent, Locale, Section } from './model'

type ChatDemo = HomeContent['chat']

export function homeChatContent(lang: Locale): ChatDemo {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  return {
    note: t('表示する数値はサンプルです。', 'Snowfall figures are illustrative.'),
    scenes: [
      {
        title: t('白馬の降雪量', 'Snow in Hakuba'),
        question: t('白馬で雪が降っているか教えて。', 'Has it been snowing in Hakuba?'),
        answer: t('はい、白馬では過去12時間で35cmの雪が降りました。そのうち20cmは直近6時間に降った分です。', 'Hakuba received 20 cm of snow in the past 6 hours and 35 cm in the past 12 hours.'),
      },
      {
        title: t('中部の降雪ランキング', 'Chubu snowfall ranking'),
        question: t('中部エリアで一番雪が降っている場所を教えて。', 'Where in the Chubu region has it snowed the most?'),
        answer: t('中部で最も雪が降ったのは白馬です。過去24時間の降雪量の上位5地点はこちらです。', 'Hakuba received the most snow in Chubu. Here are the top five stations by snowfall over the past 24 hours.'),
        ranking: [
          { station: t('白馬', 'Hakuba'), cm: 45 },
          { station: t('津南', 'Tsunan'), cm: 40 },
          { station: t('野沢温泉', 'Nozawaonsen'), cm: 36 },
          { station: t('小谷', 'Otari'), cm: 31 },
          { station: t('守門', 'Sumon'), cm: 27 },
        ],
        recommendation: t('新雪の多さで選ぶなら、白馬がおすすめです。', 'For the most fresh snow, I’d recommend Hakuba.'),
      },
    ],
  }
}

export function homeChatSections(chat: ChatDemo, lang: Locale): Section[] {
  return [
    { heading: lang === 'ja' ? 'ChatGPTでの会話例' : 'Example ChatGPT conversations', paragraphs: [chat.note] },
    ...chat.scenes.map(scene => ({
      heading: scene.title,
      paragraphs: [
        '@Powdercrawl ' + scene.question,
        scene.answer,
        ...(scene.ranking ?? []).map((row, i) => (i + 1) + '. ' + row.station + ' — ' + row.cm + ' cm'),
        ...(scene.recommendation ? [scene.recommendation] : []),
      ],
    })),
  ]
}

export function renderHomeChat(chat: ChatDemo, lang: Locale) {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const pause = t('一時停止', 'Pause')
  const scenes = chat.scenes.map(scene => {
    const ranking = scene.ranking ? '<ol class="chat-ranking">' + scene.ranking.map(row =>
      '<li><span>' + escapeHtml(row.station) + '</span><b>' + row.cm + ' cm</b></li>').join('') + '</ol>' : ''
    return `<article data-chat-scene aria-label="${escapeHtml(scene.title)}">
      <p class="chat-question" data-chat-question><span class="visually-hidden">${t('あなた', 'You')} · </span><strong>@Powdercrawl</strong> <span data-chat-prompt>${escapeHtml(scene.question)}</span></p>
      <div class="chat-reply">
        <div class="chat-pending" data-chat-pending hidden aria-hidden="true"><img src="/powdercrawl-icon.png" alt="" width="22" height="22">${t('Powdercrawl に問い合わせ中...', 'Checking with Powdercrawl...')}</div>
        <div class="chat-answer" data-chat-answer>
          <p>${escapeHtml(scene.answer)}</p>${ranking}
          ${scene.recommendation ? '<p class="chat-recommendation">' + escapeHtml(scene.recommendation) + '</p>' : ''}
        </div>
      </div>
    </article>`
  }).join('')
  return `<section class="chat-stage" id="chat-title" aria-label="${t('Powdercrawlでの会話例', 'Powdercrawl conversation examples')}">
    <div class="chat-window" data-chat-demo>
      <div class="chat-transcript"><div class="chat-scenes">${scenes}</div></div>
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
