// Works out which language was spoken. The browser writes down the same speech
// three times, once per language; only the right one is full of that language's
// own everyday words, the others are sound-alikes.
const words = text => new Set(text.split(' '));
const COMMON = {
  en: words('how what why when where who which did do does is are was were have has you your the a an of to in for with about and i my me we can could will would should tell please hello hi thanks thank yes no not start started any there this that it from say speak explain again english hindi telugu'),
  hi: words('है हैं हूँ हूं था थे थी क्या कैसे कैसी कब कहाँ कहां क्यों कौन कितने कितनी किस में मे की का के को से ने पर और या तो भी नहीं हाँ हां जी आप आपका आपकी आपके आपने आपको मैं मैंने मुझे मेरा मेरी मेरे हम हमें अपना अपनी अपने यह ये वह वो इस उस एक कर करें करते करता करना करूँ करूं किया रहे रहा रही हो होता होती बताइए बताओ बताएं बता सकते सकता चाहिए चाहता शुरू काम नमस्ते बारे लिए बहुत कुछ'),
  te: words('మీరు మీ మీకు మీది నేను నా నాకు మేము మా మనం ఏమి ఏంటి ఏం ఎలా ఎప్పుడు ఎక్కడ ఎందుకు ఎవరు ఎంత ఎన్ని ఏ ఈ ఆ ఇది అది ఇక్కడ అక్కడ ఉంది ఉన్నారు ఉన్నాయి ఉన్నాను కాదు లేదు అవును చెప్పండి చెప్తారా గురించి కోసం నుంచి నుండి తో కి లో ని మరియు కానీ చాలా పని ఏమైనా ఏమైన నిజమైన ముందు నమస్తే నమస్కారం కావాలి చేయాలి ఒక మొదలు బాగున్నారా'),
};
// Telugu builds long words, so its endings say more than any list.
const TELUGU_ENDING = /(ారు|ారా|ాను|ాము|ాడు|ింది|ంది|ండి|ాలి|ాయి|ాయా|చ్చా|ట్టా|ుంది|న్నా|ించి|ిస్తే|ాలంటే|తారు|స్తారు|గలరా|లోకి|ులు|ాలు)$/u;

const tokens = text => text.toLowerCase().normalize('NFC').split(/[^\p{L}\p{M}\u200c\u200d]+/u).filter(Boolean);

/** How many of the language's own words are in the text. */
function own(language, text) {
  return tokens(text).filter(word => COMMON[language].has(word) || (language === 'te' && word.length > 3 && TELUGU_ENDING.test(word))).length;
}

/**
 * `heard` maps each language to what was written down in it. The wrong ones drop
 * words, so all are measured against the longest. A tie keeps the `usual` language.
 */
export function pickLanguage(heard, usual) {
  const longest = Math.max(1, ...Object.values(heard).map(text => tokens(text).length));
  let best = usual;
  let score = 0;
  for (const [language, text] of Object.entries(heard)) {
    if (!text) continue;
    const value = own(language, text) / longest + tokens(text).length / longest * 0.2 + (language === usual ? 0.05 : 0);
    if (value > score) [best, score] = [language, value];
  }
  return best;
}
