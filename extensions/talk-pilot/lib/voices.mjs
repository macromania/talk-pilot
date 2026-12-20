// GPT-Live voices that the Azure deployment accepted on 2026-12-20. The newest API voices
// (yaz, orkun, aabha, yomna, nader, senda, lino, sandeul, bailin, tanyang) were rejected.
export const VOICES = [
    { id: "marin", describe: "English, natural (default)" },
    { id: "cedar", describe: "English, natural" },
    { id: "alloy", describe: "English" },
    { id: "ash", describe: "English" },
    { id: "ballad", describe: "English" },
    { id: "coral", describe: "English" },
    { id: "echo", describe: "English" },
    { id: "sage", describe: "English" },
    { id: "shimmer", describe: "English" },
    { id: "verse", describe: "English" },
    { id: "gleam", describe: "English, North American, feminine" },
    { id: "meridian", describe: "English, North American, masculine" },
    { id: "halo", describe: "English, British, feminine" },
    { id: "vesper", describe: "English, British, masculine" },
    { id: "willow", describe: "English, Irish, feminine" },
    { id: "stone", describe: "English, Irish, masculine" },
    { id: "pearl", describe: "English, Australian, feminine" },
    { id: "quartz", describe: "English, Australian, feminine" },
    { id: "ripple", describe: "English, Australian, masculine" },
    { id: "delta", describe: "English, Southern U.S., feminine" },
    { id: "cinder", describe: "English, Southern U.S., masculine" },
    { id: "beacon", describe: "English, Filipino, masculine" },
    { id: "bossa", describe: "Portuguese, Brazilian, feminine" },
    { id: "tempo", describe: "Portuguese, Brazilian, masculine" },
    { id: "calandria", describe: "Spanish, Argentine, feminine" },
    { id: "compas", describe: "Spanish, Argentine, masculine" },
    { id: "hornero", describe: "Spanish, Argentine, masculine" },
    { id: "luciernaga", describe: "Spanish, Mexican, feminine" },
    { id: "destello", describe: "Spanish, Mexican, masculine" },
    { id: "nuri", describe: "German, feminine" },
    { id: "juni", describe: "German, feminine" },
    { id: "flitz", describe: "German, masculine" },
    { id: "brise", describe: "French, feminine" },
    { id: "sillage", describe: "French, masculine" },
    { id: "nira", describe: "Hindi, feminine" },
    { id: "harema", describe: "Japanese, feminine" },
    { id: "shida", describe: "Japanese, masculine" },
    { id: "noeul", describe: "Korean, feminine" },
];

const capitalize = (id) => id[0].toUpperCase() + id.slice(1);

export const voiceLabel = (voice) => `${voice.id} — ${voice.describe}`;

/** Finds a voice by its id or by the label the picker showed. */
export function findVoice(text) {
    const wanted = String(text ?? "").trim().toLowerCase().split(/\s/)[0];
    return VOICES.find((voice) => voice.id === wanted) ?? null;
}

/** The sentence a voice says when it is picked. */
export function voiceSample(id) {
    return `Hi, I'm ${capitalize(id)}. This is how I'll read Copilot's replies to you.`;
}
