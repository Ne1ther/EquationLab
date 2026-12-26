// Images stay in the editor until the user asks the native worker to recognize one.
window.mountFormulaOcr = (native, captureEditor) => {
  const t = (zh, en) => window.workbenchEnglish ? en : zh;
  const button = document.createElement('button');
  button.id = 'formula-ocr';
  button.textContent = 'OCR';
  button.title = '识别公式截图 · Recognize formula image';
  button.setAttribute('aria-haspopup', 'dialog');
  document.getElementById('copy-latex').before(button);

  const panel = document.createElement('dialog');
  panel.id = 'ocr-panel';
  panel.setAttribute('aria-labelledby', 'ocr-title');
  panel.innerHTML = `
    <style>
      #formula-ocr {font:600 11px -apple-system,sans-serif;padding:4px 7px;color:var(--editor-accent);background:transparent;border-color:var(--line)}
      #formula-ocr:hover,#ocr-panel button:hover {background:color-mix(in srgb,var(--editor-accent) 10%,transparent)}
      #ocr-panel {width:min(430px,94vw);padding:20px;border-radius:14px;border:1px solid var(--line);color:inherit;background:Canvas;box-shadow:0 12px 40px #0003}
      #ocr-panel::backdrop {background:#12192642}
      #ocr-panel[open] {display:grid;gap:12px}
      #ocr-panel [hidden] {display:none}
      #ocr-panel h2,#ocr-panel p {margin:0;color:inherit;line-height:1.5;overflow-wrap:anywhere}
      #ocr-panel h2 {font-size:15px}
      #ocr-panel .row {display:flex;gap:8px;align-items:center;justify-content:space-between}
      #ocr-panel button,#ocr-panel select,#ocr-panel textarea {font:inherit;color:inherit;background:transparent;border:1px solid var(--line);padding:6px 10px;border-radius:7px}
      #ocr-panel select {max-width:78%;min-width:0}
      #ocr-panel textarea {width:100%;resize:vertical;font:12px/1.5 ui-monospace,monospace}
      #ocr-panel .image {display:grid;gap:6px;place-items:center;min-height:94px;padding:10px;border:1px dashed var(--editor-accent);border-radius:8px}
      #ocr-panel .image:focus-within {background:color-mix(in srgb,var(--editor-accent) 5%,transparent)}
      #ocr-panel .image button {color:var(--editor-accent);font-weight:600;border:0}
      #ocr-panel .paste {text-align:center;cursor:default;caret-color:transparent;outline:none;color:var(--native-secondary)}
      #ocr-panel img {max-width:100%;max-height:24vh;object-fit:contain}
      #ocr-panel .primary {background:var(--editor-accent,#1672ff);color:white;border:0}
      #ocr-panel button:disabled {opacity:.5;cursor:default}
      #ocr-panel [role=status] {white-space:pre-line;color:var(--native-secondary);user-select:text}
    </style>
    <div class="row"><h2 id="ocr-title"></h2><button class="close"></button></div>
    <input type="file" accept="image/png,image/jpeg,image/webp" hidden>
    <div class="image"><img alt="" hidden><button></button><span class="paste" contenteditable="true" spellcheck="false" autofocus></span></div>
    <label class="row"><span></span><select></select></label>
    <label class="permission" hidden><input type="checkbox"><span></span></label>
    <p role="status" aria-live="polite"></p>
    <textarea aria-label="LaTeX" spellcheck="false" rows="3" readonly hidden></textarea>
    <div class="row"><button class="recognize"></button><button class="primary"></button></div>`;
  document.body.append(panel);
  const get = selector => panel.querySelector(selector);
  const file = get('[type=file]'), picture = get('img'), choose = get('.image button'), paste = get('.paste');
  const select = get('select'), allow = get('[type=checkbox]'), status = get('[role=status]');
  const recognize = get('.recognize'), output = get('textarea'), apply = get('.primary');
  let providers = [], frameLimit, image, busy, commit, version = 0;
  const provider = () => providers.find(entry => entry.id === select.value);
  function refresh() {
    const selected = provider();
    get('.permission').hidden = !selected?.remote;
    get('.permission span').textContent = t('允许本次上传至 ', 'Allow this upload to ') + (selected?.origin ?? '');
    select.disabled = busy || !providers.length;
    choose.disabled = allow.disabled = busy;
    recognize.disabled = busy || !image || !selected?.configured || (selected.remote && !allow.checked);
    apply.disabled = busy || !output.value || output.getAttribute('aria-invalid') === 'true';
  }
  function resetResult() {
    output.value = '';
    output.removeAttribute('aria-invalid');
    output.hidden = true;
    allow.checked = false;
    status.textContent = provider()?.hint ?? t('点击识别才会把图片交给所选后端。', 'Only Recognize sends the image to the selected provider.');
    refresh();
  }
  function clear() {
    version++;
    image = commit = null;
    picture.hidden = true;
    picture.removeAttribute('src');
    file.value = output.value = status.textContent = '';
    providers = [];
    select.replaceChildren();
    busy = false;
  }
  async function open(incoming) {
    if (panel.open && busy) return;
    if (!panel.open) {
      clear();
      commit = captureEditor();
      get('h2').textContent = t('识别公式截图', 'Recognize formula image');
      get('.close').textContent = t('关闭', 'Close');
      choose.textContent = t('选择或拖入图片', 'Choose or drop an image');
      paste.textContent = t('⌘V 粘贴公式或 PDF 区域截图', 'Paste a formula or PDF crop with ⌘V');
      get('label.row span').textContent = t('识别后端', 'Provider');
      recognize.textContent = t('识别', 'Recognize');
      apply.textContent = t('替换当前公式', 'Replace current formula');
      resetResult();
      panel.showModal();
      paste.focus();
    }
    const current = ++version;
    try {
      if (!providers.length) {
        const info = await native('ocrProviders');
        if (current !== version) return;
        frameLimit = info.maxRequestBytes;
        providers = info.providers;
        for (const entry of providers) {
          const label = entry.id === 'local-cli' ? t('本地命令', 'Local CLI') : entry.origin || 'OpenAI-compatible';
          select.add(new Option(label + (entry.configured ? '' : t('（未配置）', ' (disabled)')), entry.id));
        }
        select.value = (providers.find(p => p.configured && !p.remote) ?? providers[0]).id;
        resetResult();
      }
      if (!incoming) return;
      image = null;
      picture.hidden = true;
      picture.removeAttribute('src');
      resetResult();
      if (!/^image\/(png|jpeg|webp)$/i.test(incoming.type)) throw Error(t('请使用 PNG、JPEG 或 WebP 截图。', 'Choose PNG, JPEG or WebP.'));
      const sizeError = t('图片过大，请裁剪到公式区域。', 'Image too large. Crop to just the formula.');
      if (Math.ceil(incoming.size / 3) * 4 > frameLimit - 512) throw Error(sizeError);
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(Error(t('无法读取图片。', 'Cannot read image.')));
        reader.onload = () => resolve(reader.result);
        reader.readAsDataURL(incoming);
      });
      if (current !== version) return;
      // Foundation JSONSerialization may also escape slashes in the base64.
      if (data.length + data.replace(/[^/]/g, '').length > frameLimit - 512) throw Error(sizeError);
      image = picture.src = data;
      picture.hidden = false;
      refresh();
    } catch (error) { if (current === version) status.textContent = error.message; }
  }
  recognize.onclick = async () => {
    if (recognize.disabled) return;
    const current = version, allowRemote = provider().remote && allow.checked;
    resetResult();
    busy = true;
    refresh();
    status.textContent = t('正在识别并检查原生公式…', 'Recognizing and checking the native equation…');
    try {
      const result = await native('ocrRecognize', { image, provider: select.value, allowRemote });
      if (current !== version) return;
      output.value = result.normalizedLatex ?? result.rawLatex;
      output.setAttribute('aria-invalid', String(!result.ok));
      output.hidden = false;
      status.textContent = result.ok
        ? [t('原生检查通过，请对照截图核对。', 'Native check passed. Compare with the image.'), ...result.diagnostics.warnings].join('\n')
        : result.diagnostics.error + t(' 可复制源码手动修正。', ' Copy the source to correct it manually.');
    } catch (error) { if (current === version) status.textContent = error.message; }
    finally { if (current === version) { busy = false; refresh(); } }
  };
  apply.onclick = () => {
    if (!commit(output.value)) {
      status.textContent = t('当前公式已改变或只读，请复制源码后重新打开。', 'The editor changed or is read-only. Copy the source and reopen.');
      return;
    }
    panel.close();
  };
  button.onclick = () => open();
  get('.close').onclick = () => panel.close();
  panel.onclose = () => { if (!panel.open) clear(); };
  choose.onclick = () => file.click();
  file.onchange = () => { const incoming = file.files[0]; file.value = ''; if (incoming) void open(incoming); };
  select.onchange = resetResult;
  allow.onchange = refresh;
  // Keep an editable paste target for WebKit while the modal makes the
  // underlying math field inert. Never insert clipboard HTML into the hint.
  paste.onbeforeinput = event => event.preventDefault();
  document.addEventListener('paste', event => {
    const clipboard = event.clipboardData;
    if (event.target === paste) event.preventDefault();
    if (!clipboard || [...(clipboard.types ?? [])].some(type => ['application/json+mathlive', 'application/x-latex'].includes(type))) return;
    const incoming = [...(clipboard.files ?? [])].find(item => item.type.startsWith('image/'))
      ?? [...(clipboard.items ?? [])].find(item => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile();
    if (!incoming) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void open(incoming);
  }, true);
  document.addEventListener('dragover', event => {
    if (panel.open || [...(event.dataTransfer?.items ?? [])].some(item => item.type.startsWith('image/'))) event.preventDefault();
  }, true);
  document.addEventListener('drop', event => {
    const incoming = event.dataTransfer?.files[0];
    if (event.target === paste) event.preventDefault();
    if (!incoming || (!panel.open && !incoming.type.startsWith('image/'))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void open(incoming);
  }, true);
};
