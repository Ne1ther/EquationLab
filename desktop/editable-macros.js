// MathLive 0.111.1 keeps MacroAtom.macroArgs separately from its editable body.
// Preserve the native command/hidden fields while committing edits in visible
// arguments before getValue(), validation, export or an undo checkpoint.
(function (host) {
  'use strict';
  const definitions = new Map();
  const installed = new WeakSet();
  const argumentLocations = new WeakMap();
  const markerPrefix = 'equationlab-owner=';
  const integralGlyphCommands = new Map([['\\int','∫'],['\\iint','∬'],['\\iiint','∭'],['\\oint','∮'],['\\oiint','∯'],['\\oiiint','∰'],['\\varointclockwise','∲'],['\\ointctrclockwise','∳']]);

  function directChildren(atom) {
    const children = [];
    if (atom?._branches) { for (const branch of Object.values(atom._branches)) if (Array.isArray(branch)) children.push(...branch); }
    else if (Array.isArray(atom?.body)) children.push(...atom.body);
    if (Array.isArray(atom?._rows)) for (const row of atom._rows) if (Array.isArray(row)) for (const cell of row) if (Array.isArray(cell)) children.push(...cell);
    return children;
  }

  function marker(atom) {
    if (atom?.command !== '\\htmlData' || typeof atom.args?.[0] !== 'string') return null;
    const values = Object.fromEntries(atom.args[0].split(',').map(part => { const at = part.indexOf('='); return [part.slice(0, at).trim(), part.slice(at + 1).trim()]; }));
    const owner = values['equationlab-owner'], index = Number(values['equationlab-arg']);
    return definitions.has(owner) && Number.isInteger(index) && index >= 1 && index <= 9 ? {owner,index} : null;
  }

  function groupAt(text, start) {
    if (text[start] !== '{') return null;
    let depth = 1, index = start + 1;
    while (index < text.length) {
      const c = text[index++];
      if (c === '\\') { if (index < text.length) index++; continue; }
      if (c === '{') depth++;
      else if (c === '}' && --depth === 0) return {value:text.slice(start + 1,index - 1),end:index};
    }
    throw Error('Unclosed editable macro argument');
  }

  function originalArguments(text, count) {
    const values = []; let index = 0;
    for (let arg = 0; arg < count; arg++) {
      while (/\s/.test(text[index] || '') && index < text.length) index++;
      if (index >= text.length) throw Error('Missing editable macro argument');
      const group = groupAt(text,index);
      if (group) { values.push(group.value); index = group.end; continue; }
      const start = index++;
      if (text[start] === '\\') {
        if (/[A-Za-z]/.test(text[index] || '')) while (/[A-Za-z]/.test(text[index] || '') && index < text.length) index++;
        else if (index < text.length) index++;
      } else if (text.codePointAt(start) > 65535) index++;
      values.push(text.slice(start,index));
    }
    if (text.slice(index).trim()) throw Error('Unexpected text after editable macro arguments');
    return values;
  }

  host.safeEquationMacroLatex = function safeEquationMacroLatex(input) {
    if (typeof input !== 'string' || !input.includes('\\')) return input;
    let result = '', index = 0;
    while (index < input.length) {
      // A legacy roman label is a declaration scoped to the surrounding
      // group. MathLive needs a braced argument to keep all its letters.
      if (input[index] === '{') {
        const label = /^\{\s*\\rm\s+([A-Za-z0-9, ]+)\}/.exec(input.slice(index));
        if (label) { result += '{\\mathrm{' + label[1] + '}}'; index += label[0].length; continue; }
      }
      if (input[index] !== '\\') { result += input[index++]; continue; }
      const match = /^\\([A-Za-z]+)/.exec(input.slice(index));
      if (!match) { result += input.slice(index,index + 2); index += 2; continue; }
      if (match[1] === 'text' || match[1] === 'textrm') {
        let at = index + match[0].length; while (at < input.length && /\s/.test(input[at])) at++;
        let group; try { group = groupAt(input,at); } catch { /* Preserve incomplete text input. */ }
        if (group) { result += input.slice(index,group.end); index = group.end; continue; }
      }
      const definition = definitions.get(match[1]), start = index;
      index += match[0].length;
      if (!definition?.count) { result += match[0]; continue; }
      const values = []; let at = index, complete = true;
      try {
        for (let arg = 0; arg < definition.count; arg++) {
          while (at < input.length && /\s/.test(input[at])) at++;
          if (at >= input.length) { complete = false; break; }
          const group = groupAt(input,at);
          if (group) { values.push(group.value); at = group.end; continue; }
          const first = at++;
          if (input[first] === '\\') { if (/[A-Za-z]/.test(input[at] || '')) while (at < input.length && /[A-Za-z]/.test(input[at])) at++; else if (at < input.length) at++; }
          else if (input.codePointAt(first) > 65535) at++;
          values.push(input.slice(first,at));
        }
      } catch { complete = false; }
      if (!complete) { result += input.slice(start,index); continue; }
      // MathLive treats a trailing \\ \hline as a new row of placeholders.
      // The last native row rule already records this border. Put its LaTeX
      // back when serializing so public copies also keep the bottom line.
      if (match[1] === 'mtpartition' && /[123]$/.test(values[0])) {
        values[2] = values[2].replace(/\\\\\s*\\hline\s*(?=\\end\{array\}\s*$)/,'');
      }
      result += match[0] + values.map(value => `{${value === '' ? '{}' : host.safeEquationMacroLatex(value)}}`).join('');
      index = at;
    }
    return result;
  };

  host.installEquationMacroEditing = function installEquationMacroEditing(mathfield) {
    if (!mathfield || installed.has(mathfield)) return;
    installed.add(mathfield);
    let settingValue = false;
    for (const method of ['insert','setValue']) {
      const original = mathfield[method];
      if (typeof original === 'function') Object.defineProperty(mathfield,method,{configurable:true,writable:true,value:function(value,...args) {
        if (method === 'setValue' && !settingValue) host.resetEquationTypingStyle?.();
        const result = original.call(this,host.safeEquationMacroLatex(value),...args);
        if (method === 'setValue' && !settingValue) host.resetMathLiveHistory?.(mathfield);
        return result;
      }});
    }
    let owner = mathfield, descriptor;
    while (owner && !(descriptor = Object.getOwnPropertyDescriptor(owner,'value'))) owner = Object.getPrototypeOf(owner);
    if (descriptor?.set) Object.defineProperty(mathfield,'value',{configurable:true,enumerable:descriptor.enumerable,get:descriptor.get ? function() {return descriptor.get.call(this);} : undefined,set:function(value) {
      // MathLive's own value setter delegates to setValue. Reset once.
      host.resetEquationTypingStyle?.();
      settingValue = true;
      try { descriptor.set.call(this,host.safeEquationMacroLatex(value)); }
      finally { settingValue = false; }
      host.resetMathLiveHistory?.(mathfield);
    }});
    const current = typeof mathfield.value === 'string' ? mathfield.value : null;
    if (current !== null) {
      const safe = host.safeEquationMacroLatex(current);
      if (safe !== current && typeof mathfield.setValue === 'function') {
        const selection = mathfield.selection;
        mathfield.setValue(safe,{silenceNotifications:true});
        if (selection) mathfield.selection = selection;
      }
    }
  };

  // Only our implementation markers are removed. User-authored htmlData stays
  // intact and will continue through the normal parser/capability checks.
  function withoutMarkers(text) {
    let result = '', index = 0;
    while (index < text.length) {
      if (text.startsWith('\\htmlData',index) && !/[A-Za-z]/.test(text[index + 9] || '')) {
        let at = index + 9; while (/\s/.test(text[at] || '') && at < text.length) at++;
        const data = groupAt(text,at); if (data) {
          at = data.end; while (/\s/.test(text[at] || '') && at < text.length) at++;
          const body = groupAt(text,at);
          if (body && data.value.split(',').some(part => part.trim().startsWith(markerPrefix))) { result += withoutMarkers(body.value); index = body.end; continue; }
        }
      }
      // Escaped backslashes/braces must not turn into an implementation marker.
      if (text[index] === '\\' && /[\\{}]/.test(text[index + 1] || '')) { result += text.slice(index,index + 2); index += 2; }
      else result += text[index++];
    }
    return result;
  }

  host.prepareEquationMacros = function prepareEquationMacros(source) {
    const result = {};
    for (const [key,input] of Object.entries(source || {})) {
      const name = key.replace(/^\\/,''), definition = typeof input === 'string' ? {def:input} : {...input};
      if (typeof definition.def !== 'string') { result[key] = input; continue; }
      const indices = [...definition.def.matchAll(/#([1-9])/g)].map(match => Number(match[1]));
      const count = Number.isInteger(definition.args) ? definition.args : Math.max(0,...indices);
      if (count < 0 || count > 9) throw Error('Unsupported editable macro argument count');
      const visible = new Set(indices);
      const alreadyPrepared = definition.def.includes(`equationlab-owner=${name},`);
      let body = definition.def;
      if (count && !alreadyPrepared) {
        body = body.replace(/#([1-9])/g,(parameter,digit,offset,text) => {
          let slashes = 0; for (let p = offset - 1; p >= 0 && text[p] === '\\'; p--) slashes++;
          if (slashes % 2 || text[offset - 1] === '#') return parameter;
          return `\\htmlData{equationlab-owner=${name},equationlab-arg=${digit}}{${parameter}}`;
        });
      }
      const direct = /^#([1-9])$/.exec(definition.def)?.[1];
      definitions.set(name,{count,visible,direct:direct ? Number(direct) : undefined});
      result[key] = {...definition,def:body,args:count,expand:false,captureSelection:count === 0};
    }
    return result;
  };

  const fontMacros = new WeakMap();
  const validFamily = value => typeof value === 'string' && !!value.trim() &&
    [...value].length <= 128 && !/\p{Cc}/u.test(value);
  host.validEquationFontFamily = validFamily;
  host.equationFontMacro = atom => fontMacros.get(atom);

  // Deserialize only the new wrapper using MathLive's own atom classes.
  // The detached model never reparses or replaces the rest of the formula.
  host.makeEquationWrapper = function(model, json) {
    const scratch = new model.constructor(model.mathfield, 'math', model.root);
    scratch.setState({mode:'math',selection:{ranges:[[0,0]]},content:{type:'root',body:[json]}});
    return scratch.root.removeBranch('body')[0];
  };
  host.makeEquationFontMacro = function(model, binding) {
    const {slot, family, bits} = binding;
    const name = slot ? 'mtslot' : 'mtfont', count = definitions.get(name).count;
    const prefix = slot ? '{' + slot + '}' : '{' + family.replace(/[{}%$#&_\\]/g,'\\$&') + '}{' + bits + '}';
    const macro = host.makeEquationWrapper(model,{
      type:'macro', command:'\\' + name, captureSelection:false, args:prefix + '{{}}',
      body:[{type:'mord',command:'\\htmlData',args:[markerPrefix + name + ',equationlab-arg=' + count],body:[]}]
    });
    fontMacros.set(macro,binding);
    return macro;
  };

  // MathLive has its own fixed set of math variants. Override the painted
  // glyphs only, leaving the editable argument and serialized style intact.
  function renderFontMacro(context) {
    const result = Object.getPrototypeOf(this).render.call(this,context);
    const {family,bits} = this.equationTypeface;
    function paint(box) {
      if (box.value && !box.cssProperties?.['font-family']) {
        if (family) box.setStyle('font-family', "'" + CSS.escape(family) + "'");
        box.setStyle('font-weight', bits & 1 ? 'bold' : 'normal');
        box.setStyle('font-style', bits & 2 ? 'italic' : 'normal');
      }
      for (const child of box.children || []) paint(child);
    }
    if (result) paint(result);
    return result;
  }

  // A freshly pasted or restored tree may already lack a marker. Only
  // infer slots with a known expansion, never guess based on the old text.
  function initialLocation(atom,name,index,definition) {
    const slot = (parent,branch='body') => parent && {parent,branch};
    if (definition.direct === index) return slot(atom);
    const op = atom.body?.[1];
    if (name === 'mtbigop' || /^mtint[A-Z]$/.test(name)) {
      if (name === 'mtbigop' && index === 3) return slot(op);
      const argument = index - (name === 'mtbigop' ? 2 : 0);
      if (argument === 2) return slot(atom.body?.find(child=>child.type==='group'));
      return slot(op,argument === 3 ? 'subscript' : 'superscript');
    }
    if (name === 'mtdoublearrow') return index === 2 ? slot(op,'above') : slot(op?.body?.[1],'below');
    if (name === 'sfrac' || name === 'mtfrac') {
      const branch = index === (name === 'sfrac' ? 1 : 2) ? 'superscript' : 'subscript';
      const script = (name === 'sfrac' ? atom : op)?.body?.find(child=>child.type==='subsup'&&child[branch]);
      return name === 'sfrac' ? slot(script,branch) : slot(script?.[branch][1]);
    }
    return null;
  }

  host.syncEquationMacros = function syncEquationMacros(mathfield) {
    const model = mathfield?._mathfield?.model, root = model?.root;
    if (!root) return {changed:0,macros:0};
    let changed = 0, macros = 0, layoutChanged = false;
    const visited = new Set(), slotFonts = new Map();
    let retainedSelection;
    // Backspace can unwrap just the htmlData atom. Use the live branch and
    // its original neighbours, never stale macroArgs or the whole macro
    // expansion (which can contain other arguments and template glyphs).
    function restoreMarker(macro,name,index,location) {
      const {parent,branch,before,after} = location;
      let owner = parent;
      while (owner && owner !== macro) owner = owner.parent;
      if (!owner || !parent._branches?.[branch]) return null;
      const siblings = parent._branches[branch];
      const start = before ? siblings.indexOf(before) + 1 : 1;
      const end = after ? siblings.indexOf(after) : siblings.length;
      if (start < 1 || end < start || siblings[0]?.type !== 'first') return null;
      if (!retainedSelection && model.at && mathfield.selection?.ranges) {
        const {ranges,direction} = mathfield.selection;
        retainedSelection = {ranges:ranges.map(pair=>pair.map(offset=>model.at(offset))),direction};
      }
      // The branch sentinel is MathLive's plain Atom, also used by htmlData.
      const Atom = siblings[0].constructor;
      const restored = new Atom({type:'mord',command:'\\htmlData',
        args:[markerPrefix + name + ',equationlab-arg=' + index],body:siblings.slice(start,end)});
      parent.setChildren([...siblings.slice(0,start),restored,...siblings.slice(end)],branch);
      // When Backspace removed the entire marker, the caret is now just
      // outside the slot. Keep the next typed character inside its argument.
      for (const pair of retainedSelection?.ranges ?? []) {
        if (pair[0] === pair[1] && pair[0] === siblings[start-1]) pair.fill(restored.body[0]);
      }
      commit(restored);
      layoutChanged = true;
      return restored;
    }
    function slotFont(slot) {
      if (!slotFonts.has(slot)) {
        // Macro IDs 10/11 address MTEF User 1/2 (9/10). Face 11 is MT Extra.
        const id = slot >= 10 ? slot - 1 : slot;
        const row = mathfield.ownerDocument?.querySelector('.preference-font[data-id="' + id + '"]');
        const family = row?.querySelector('input')?.value.trim();
        const bits = Number(row?.querySelector('select')?.value ?? (slot === 7 ? 1 : slot === 3 ? 2 : 0));
        slotFonts.set(slot,{family:validFamily(family) ? family : null,bits});
      }
      return slotFonts.get(slot);
    }
    function commit(atom) {
      if (!atom || visited.has(atom)) return;
      visited.add(atom);
      for (const child of directChildren(atom)) commit(child);
      if (marker(atom)) {
        // This also protects serialization if editing promotes a marked body
        // outside its original macro. No htmlData reaches native conversion.
        if (!atom.equationMarkerSerializer) {
          Object.defineProperty(atom,'equationMarkerSerializer',{value:true});
          atom._serialize = function(options) { return this.bodyToLatex(options || {}); };
          atom.isDirty = true;
        }
      }
      const name = atom.type === 'macro' ? atom.command?.replace(/^\\/,'') : null, definition = definitions.get(name);
      if (!definition || definition.count === 0) return;
      macros++;
      const old = originalArguments(atom.macroArgs || '',definition.count), current = new Map();
      if (name === 'mtslot' || name === 'mtfont') {
        const binding = name === 'mtslot' ? {slot:Number(old[0])} :
          {family:old[0].replace(/\\([{}%$#&_\\])/g,'$1'),bits:Number(old[1])};
        if (name === 'mtslot' ? /^(1|2|3|7|10|11)$/.test(old[0]) :
            validFamily(binding.family) && /^[0-3]$/.test(old[1])) {
          fontMacros.set(atom,binding);
          const face = binding.slot ? slotFont(binding.slot) : binding;
          if (face.family !== atom.equationTypeface?.family || face.bits !== atom.equationTypeface?.bits) {
            atom.equationTypeface = face;
            atom.render = renderFontMacro;
            layoutChanged = true;
          }
        }
      }
      if (name === 'mtbigop' && ['21','22'].includes(old[0])) {
        // The shared macro definition cannot branch on its native selector.
        // Reflect the original selector in the rendered operator while the
        // macro continues to serialize its untouched native template fields.
        const operators = directChildren(atom).filter(child => child.command === '\\mathop');
        const placement = old[0] === '21' ? 'adjacent' : 'over-under';
        if (operators.length === 1 && operators[0].subsupPlacement !== placement) {
          operators[0].subsupPlacement = placement; operators[0].explicitSubsupPlacement = true;
          operators[0].isDirty = true; layoutChanged = true;
        }
      }
      const locations = argumentLocations.get(atom) ?? new Map();
      function collect(node) {
        if (node.type === 'macro' && node.command === atom.command) return;
        const tag = marker(node);
        if (tag?.owner === name) {
          const before = node.leftSibling;
          locations.set(tag.index,{parent:node.parent,branch:node.parentBranch,
            before:before?.type === 'first' ? null : before,after:node.rightSibling});
          const value = withoutMarkers(node.bodyToLatex({expandMacro:false,skipPlaceholders:false}));
          const values = current.get(tag.index) || []; values.push(value); current.set(tag.index,values);
          // An argument may itself contain the same macro; its markers belong
          // to the inner instance, already committed in post-order.
          return;
        }
        for (const child of directChildren(node)) collect(child);
      }
      for (const child of directChildren(atom)) collect(child);
      argumentLocations.set(atom,locations);
      for (const index of definition.visible) {
        if (current.has(index)) continue;
        const location = locations.get(index) ?? initialLocation(atom,name,index,definition);
        const restored = location && restoreMarker(atom,name,index,location);
        if (restored) collect(restored);
      }
      const next = old.map((value,index) => {
        if (!definition.visible.has(index + 1)) return withoutMarkers(value);
        const values = (current.get(index + 1) || ['']).map(edited => {
          // In a preserved big operator #3 is its original glyph, not a new
          // integral template. MathLive canonicalizes a literal contour glyph
          // to a command; retaining the original prevents an unedited glyph
          // from becoming a nested integral during Native reconstruction.
          return name === 'mtbigop' && index === 2 && integralGlyphCommands.get(edited.trim()) === value ? value : edited;
        });
        const edits = [...new Set(values.filter(v => v !== value))];
        if (edits.length > 1) throw Error(`Conflicting edits in repeated macro argument ${name}#${index + 1}`);
        return edits[0] ?? values[0];
      });
      if (name === 'mtpartition' && /[123]$/.test(next[0]) && !/\\hline\s*\\end\{array\}\s*$/.test(next[2])) {
        next[2] = next[2].replace(/\\end\{array\}\s*$/,'\\\\\\hline \\end{array}');
      }
      const serialized = next.map(value => `{${value === '' ? '{}' : value}}`).join('');
      if (serialized !== atom.macroArgs) { atom.macroArgs = serialized; atom.isDirty = true; changed++; }
    }
    commit(root);
    // Reassigning the same public selection schedules a paint without moving
    // the caret or changing the preserved macro/undo contents.
    if (retainedSelection) {
      const ranges = retainedSelection.ranges.map(pair=>pair.map(atom=>model.offsetOf(atom)));
      if (ranges.every(pair=>pair.every(offset=>offset>=0))) mathfield.selection = {ranges,direction:retainedSelection.direction};
    } else if (layoutChanged && mathfield.selection) mathfield.selection = mathfield.selection;
    return {changed,macros};
  };
})(typeof window === 'undefined' ? globalThis : window);
