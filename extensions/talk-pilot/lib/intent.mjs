function normalize(text) {
    return String(text ?? "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s']/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
}

const STOP =
    /^(ok |okay |hey |please )?(stop|cancel|abort|halt)( (it|that|this|now|please|everything|the agent|copilot|working|right now))*( please)?$/;
const NEVER_MIND = /^(oh |ok |okay )?(never ?mind|forget it|forget that)( please)?$/;
const CONTINUE = /^(ok |okay |please )?(continue|go on|keep going|carry on|resume)( (reading|please|from there))*( please)?$/;

/** True when the whole utterance asks to cancel the agent's current work, such as "stop" or "cancel that". */
export function isStopIntent(text) {
    const said = normalize(text);
    return STOP.test(said) || NEVER_MIND.test(said);
}

/** True when the whole utterance asks to resume an interrupted read-out. */
export function isContinueIntent(text) {
    return CONTINUE.test(normalize(text));
}

/** Makes transcribed speech safe to type into the Copilot composer as one line. */
export function toComposerLine(text) {
    return String(text ?? "")
        .replace(/[\r\n]+/g, " ")
        .replace(/\s{2,}/g, " ")
        .trim()
        .replace(/^[/!]+\s*/, "");
}
