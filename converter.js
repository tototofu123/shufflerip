// URL to MP3/MP4 converter. Direct media URLs only, CORS required.
(function () {
  var MAX_BYTES = 300 * 1024 * 1024;
  var BLOCKED = ['youtube.com', 'youtu.be', 'instagram.com', 'tiktok.com', 'facebook.com', 'twitter.com', 'x.com'];
  var urlInput, statusEl, convertBtn, cancelBtn, downloadWrap, formatEls;
  var abortCtrl = null;

  function setStatus(msg) { statusEl.textContent = msg; }
  function selectedFormat() {
    for (var i = 0; i < formatEls.length; i++) if (formatEls[i].checked) return formatEls[i].value;
    return 'mp3';
  }
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = function () { reject(new Error('Failed to load ' + src)); };
      document.head.appendChild(s);
    });
  }
  function baseName(url) {
    try {
      var p = new URL(url).pathname.split('/').pop() || 'converted';
      return decodeURIComponent(p).replace(/\.[^.]+$/, '') || 'converted';
    } catch (e) { return 'converted'; }
  }
  function offerDownload(blob, filename) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.textContent = 'Download ' + filename;
    a.className = 'converter-download';
    downloadWrap.innerHTML = '';
    downloadWrap.appendChild(a);
  }

  async function fetchMedia(url) {
    abortCtrl = new AbortController();
    var res = await fetch(url, { signal: abortCtrl.signal });
    if (!res.ok) throw new Error('Fetch failed: HTTP ' + res.status);
    var len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_BYTES) throw new Error('File is larger than 300 MB.');
    var buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_BYTES) throw new Error('File is larger than 300 MB.');
    return { buf: buf, type: res.headers.get('content-type') || '' };
  }

  async function toMp3(buf) {
    setStatus('Decoding audio…');
    var ctx = new (window.AudioContext || window.webkitAudioContext)();
    var audio = await ctx.decodeAudioData(buf.slice(0));
    if (!window.lamejs) await loadScript('https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js');
    setStatus('Encoding MP3 at 192 kbps…');
    var channels = Math.min(2, audio.numberOfChannels);
    var enc = new window.lamejs.Mp3Encoder(channels, audio.sampleRate, 192);
    var left = audio.getChannelData(0);
    var right = channels > 1 ? audio.getChannelData(1) : left;
    function toInt16(f) {
      var out = new Int16Array(f.length);
      for (var i = 0; i < f.length; i++) {
        var s = Math.max(-1, Math.min(1, f[i]));
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      return out;
    }
    var l = toInt16(left), r = toInt16(right), parts = [], block = 1152;
    for (var i = 0; i < l.length; i += block) {
      var chunk = channels > 1
        ? enc.encodeBuffer(l.subarray(i, i + block), r.subarray(i, i + block))
        : enc.encodeBuffer(l.subarray(i, i + block));
      if (chunk.length) parts.push(new Uint8Array(chunk));
    }
    var end = enc.flush();
    if (end.length) parts.push(new Uint8Array(end));
    await ctx.close();
    return new Blob(parts, { type: 'audio/mpeg' });
  }

  async function withFfmpeg(buf, inName, outName, args) {
    setStatus('Loading converter engine…');
    if (!window.FFmpegWASM) {
      await loadScript('https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/umd/ffmpeg.js');
      await loadScript('https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.1/dist/umd/index.js');
    }
    var ffmpeg = new window.FFmpegWASM.FFmpeg();
    var base = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd';
    await ffmpeg.load({
      coreURL: await window.FFmpegUtil.toBlobURL(base + '/ffmpeg-core.js', 'text/javascript'),
      wasmURL: await window.FFmpegUtil.toBlobURL(base + '/ffmpeg-core.wasm', 'application/wasm')
    });
    await ffmpeg.writeFile(inName, new Uint8Array(buf));
    setStatus('Converting…');
    await ffmpeg.exec(args);
    var data = await ffmpeg.readFile(outName);
    return data;
  }

  async function convert() {
    downloadWrap.innerHTML = '';
    var url = urlInput.value.trim();
    if (!url) { setStatus('Paste a direct media URL first.'); return; }
    var parsed;
    try { parsed = new URL(url); } catch (e) { setStatus('That is not a valid URL.'); return; }
    var host = parsed.hostname.replace(/^www\./, '');
    if (BLOCKED.some(function (b) { return host === b || host.endsWith('.' + b); })) {
      setStatus('Page links from YouTube, Instagram, TikTok and similar sites cannot be converted in the browser. Paste a direct media file URL instead, for example a link ending in .mp4, .mp3, .webm or .mov.');
      return;
    }
    var format = selectedFormat();
    convertBtn.disabled = true; cancelBtn.style.display = '';
    try {
      setStatus('Downloading…');
      var media = await fetchMedia(url);
      var name = baseName(url);
      if (format === 'mp3') {
        var blob;
        try { blob = await toMp3(media.buf); }
        catch (e) {
          var ext = (parsed.pathname.split('.').pop() || 'bin').toLowerCase();
          var data = await withFfmpeg(media.buf, 'in.' + ext, 'out.mp3',
            ['-i', 'in.' + ext, '-vn', '-codec:a', 'libmp3lame', '-b:a', '192k', 'out.mp3']);
          blob = new Blob([data.buffer], { type: 'audio/mpeg' });
        }
        offerDownload(blob, name + '.mp3');
        setStatus('Done. MP3 ready.');
      } else {
        var isMp4 = /\.mp4$/i.test(parsed.pathname) || media.type.indexOf('video/mp4') === 0;
        if (isMp4) {
          offerDownload(new Blob([media.buf], { type: 'video/mp4' }), name + '.mp4');
          setStatus('Done. Direct MP4 ready.');
        } else if (/^audio\//.test(media.type) || /\.(mp3|wav|ogg|m4a|flac)$/i.test(parsed.pathname)) {
          setStatus('That is an audio-only file, it cannot become MP4. Choose MP3 instead.');
        } else {
          var ext2 = (parsed.pathname.split('.').pop() || 'bin').toLowerCase();
          var data2 = await withFfmpeg(media.buf, 'in.' + ext2, 'out.mp4',
            ['-i', 'in.' + ext2, '-codec', 'copy', 'out.mp4']).catch(function () {
              return withFfmpeg(media.buf, 'in.' + ext2, 'out.mp4',
                ['-i', 'in.' + ext2, '-codec:v', 'libx264', '-codec:a', 'aac', 'out.mp4']);
            });
          offerDownload(new Blob([data2.buffer], { type: 'video/mp4' }), name + '.mp4');
          setStatus('Done. MP4 ready.');
        }
      }
    } catch (e) {
      if (e && e.name === 'AbortError') setStatus('Cancelled.');
      else setStatus('Could not convert: ' + (e && e.message ? e.message : e) + ' The source must allow browser access (CORS).');
    } finally {
      convertBtn.disabled = false; cancelBtn.style.display = 'none';
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    urlInput = document.getElementById('converterUrl');
    statusEl = document.getElementById('converterStatus');
    convertBtn = document.getElementById('converterBtn');
    cancelBtn = document.getElementById('converterCancel');
    downloadWrap = document.getElementById('converterDownload');
    formatEls = document.querySelectorAll('input[name="converterFormat"]');
    if (!convertBtn) return;
    convertBtn.addEventListener('click', convert);
    cancelBtn.addEventListener('click', function () { if (abortCtrl) abortCtrl.abort(); });
  });
})();
