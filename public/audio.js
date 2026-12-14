let active;
export function stop() {
  active?.pause();
  window.speechSynthesis?.cancel();
}
export function sound(id, options) {
  return (
    "/pronunciation/" + encodeURIComponent(id) + "?source=" + options.source
  );
}
export function speak(id, word, options, toast) {
  stop();
  const clip = (active = new Audio(sound(id, options)));
  clip.playbackRate = options.rate;
  clip.play().catch((err) => {
    if (active !== clip || err.name === "AbortError") return;
    if (options.source === "auto" && word && window.speechSynthesis) {
      const utter = new SpeechSynthesisUtterance(word);
      utter.lang = "en-US";
      utter.rate = options.rate;
      utter.onerror = () => toast("无法朗读，请检查语音设置");
      speechSynthesis.speak(utter);
    } else toast("音频不可用，请检查发音来源");
  });
}
