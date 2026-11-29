'use strict';

(() => {
  const proto = HTMLMediaElement.prototype;
  const nativePlay = proto.play;
  const dispatch = EventTarget.prototype.dispatchEvent;
  const reflectApply = Reflect.apply;
  const Custom = CustomEvent;

  function play() {
    try {
      reflectApply(dispatch, window, [new Custom('volumecontrol:play', { detail: this })]);
    } catch {}
    return reflectApply(nativePlay, this, arguments);
  }

  Object.defineProperty(proto, 'play', {
    ...Object.getOwnPropertyDescriptor(proto, 'play'),
    value: play,
  });
})();
