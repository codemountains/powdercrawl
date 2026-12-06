// A romanized reading for English search and display. The original kana remains available.
const syllables = new Map<string, string>();
for (const [kana, roman] of [
  ['アイウエオ', 'a i u e o'],
  ['カキクケコ', 'ka ki ku ke ko'],
  ['ガギグゲゴ', 'ga gi gu ge go'],
  ['サシスセソ', 'sa shi su se so'],
  ['ザジズゼゾ', 'za ji zu ze zo'],
  ['タチツテト', 'ta chi tsu te to'],
  ['ダヂヅデド', 'da ji zu de do'],
  ['ナニヌネノ', 'na ni nu ne no'],
  ['ハヒフヘホ', 'ha hi fu he ho'],
  ['バビブベボ', 'ba bi bu be bo'],
  ['パピプペポ', 'pa pi pu pe po'],
  ['マミムメモ', 'ma mi mu me mo'],
  ['ヤユヨ', 'ya yu yo'],
  ['ラリルレロ', 'ra ri ru re ro'],
  ['ワヲン', 'wa o n'],
]) {
  const sounds = roman.split(' ');
  [...kana].forEach((letter, i) => {
    syllables.set(letter, sounds[i]);
  });
}

export function romanize(kana: string): string {
  const letters = [...kana.normalize('NFKC')];
  let result = '';
  let doubled = false;
  for (let i = 0; i < letters.length; i++) {
    const letter = letters[i];
    if (letter === 'ッ') {
      doubled = true;
      continue;
    }
    if (letter === 'ー') continue;
    let sound = syllables.get(letter) ?? letter;
    const glide = { ャ: 'a', ュ: 'u', ョ: 'o' }[letters[i + 1]];
    if (glide && sound.endsWith('i')) {
      sound = sound.slice(0, -1) + (/^(shi|chi|ji)$/.test(sound) ? '' : 'y') + glide;
      i++;
    }
    result += (doubled ? (sound.startsWith('ch') ? 't' : sound[0]) : '') + sound;
    doubled = false;
  }
  const name = result.replace(/ou|oo/g, 'o').replace(/uu/g, 'u');
  return name.charAt(0).toUpperCase() + name.slice(1);
}
