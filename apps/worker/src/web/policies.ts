import { DAY } from '@powdercrawl/snow-data/jma/source'
import { adoptedPrivacy, adoptedTerms } from './adopted-policies'
import { privacyPage } from './privacy'
import { revisedTermsSections } from './terms'
import { link, localPath, type Locale, type Page, type Section } from './model'

export function policyPage(path: '/terms' | '/privacy', lang: Locale, announcedOn: string | null, now: number): Page {
  if (announcedOn === null) return path === '/terms' ? adoptedTerms(lang) : adoptedPrivacy(lang)

  const published = Date.parse(announcedOn + 'T00:00:00+09:00')
  const dates = new Intl.DateTimeFormat(lang === 'ja' ? 'ja-JP' : 'en-US', { dateStyle: 'long', timeZone: 'Asia/Tokyo' })
  const announcementDate = dates.format(published)
  if (path === '/privacy') return privacyPage(lang, announcementDate)

  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const effective = published + 7 * DAY
  const effectiveDate = dates.format(effective)
  const original = adoptedTerms(lang)
  const revised = revisedTermsSections(lang)
  if (now >= effective) {
    return {
      title: original.title,
      description: t(`2026年12月1日制定。改定規約の適用日 ${effectiveDate}（日本時間）`,
        `Adopted December 1, 2026. Revised terms effective ${effectiveDate} (JST).`),
      sections: revised,
    }
  }

  const notice: Section = {
    heading: t('改定のお知らせ', 'Notice of revised terms'),
    paragraphs: [
      t(`${announcementDate}に改定をお知らせします。改定後の利用規約は${effectiveDate}午前0時（日本時間）から適用します。それまでは下記の「適用中の利用規約」が適用されます。`,
        `These changes were announced on ${announcementDate}. The revised terms take effect at 00:00 JST on ${effectiveDate}. Until then, the terms under “Terms currently in effect” apply.`),
      t('改定版は、日本法を準拠法と明記します。また、商用利用を含む観測値の再利用と出典の示し方、現地で確認する情報、自動照会の利用条件、運営者の責任の範囲を具体化します。',
        'The revised terms specify that Japanese law governs them. They clarify how to reuse and credit observations, including for commercial use, what to check in the field, how to use automated queries and the scope of the operator’s liability.'),
    ],
    links: [
      link(t('適用中の規約を読む', 'Read the current terms'), localPath('/terms#current', lang)),
      link(t('改定後の規約を読む', 'Read the revised terms'), localPath('/terms#revised', lang)),
    ],
  }
  return {
    title: original.title,
    description: original.description,
    sections: [
      notice,
      { id: 'current', heading: t('適用中の利用規約', 'Terms currently in effect') },
      ...original.sections.map(section => ({ ...section, headingLevel: 3 as const })),
      { id: 'revised', heading: t('改定後の利用規約', 'Revised terms') },
      ...revised.map(section => ({ ...section, id: 'revised-' + section.id, headingLevel: 3 as const })),
    ],
  }
}
