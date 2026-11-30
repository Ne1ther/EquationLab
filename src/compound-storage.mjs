import CFB from 'cfb';

const endOfChain = 0xfffffffe;

export function writeCompoundStorage(storage) {
  const file = Buffer.from(CFB.write(storage, {type:'buffer'}));
  const sectorSize = 2 ** file.readUInt16LE(30);
  const miniSectorSize = 2 ** file.readUInt16LE(32);
  const entriesPerSector = sectorSize / 4;
  const sectorOffset = id => (id + 1) * sectorSize;
  const fatCount = file.readUInt32LE(44);
  const fatSectors = [];
  for (let i = 0; i < Math.min(fatCount, 109); i++) {
    fatSectors.push(file.readUInt32LE(76 + i * 4));
  }
  let difat = file.readUInt32LE(68);
  while (fatSectors.length < fatCount) {
    const offset = sectorOffset(difat);
    for (let i = 0; i < entriesPerSector - 1 && fatSectors.length < fatCount; i++) {
      fatSectors.push(file.readUInt32LE(offset + i * 4));
    }
    difat = file.readUInt32LE(offset + sectorSize - 4);
  }
  const fatEntryOffset = id => sectorOffset(fatSectors[Math.floor(id / entriesPerSector)]) + id % entriesPerSector * 4;

  // cfb 1.2.2 pads both allocation tables with ENDOFCHAIN. MS-CFB
  // requires FREESECT for entries beyond the file and mini stream ends.
  // Change only the padding. The library still allocates all stream chains.
  const fileSectors = file.length / sectorSize - 1;
  for (let id = fileSectors; id < fatCount * entriesPerSector; id++) {
    file.writeUInt32LE(0xffffffff, fatEntryOffset(id));
  }

  const firstDirectorySector = file.readUInt32LE(48);
  const rootEntry = sectorOffset(firstDirectorySector);
  let miniSectors = Math.ceil(file.readUInt32LE(rootEntry + 120) / miniSectorSize);
  let miniFat = file.readUInt32LE(60);
  const miniFatCount = file.readUInt32LE(64);
  for (let i = 0; i < miniFatCount; i++) {
    const offset = sectorOffset(miniFat);
    const used = Math.min(entriesPerSector, miniSectors);
    file.fill(0xff, offset + used * 4, offset + sectorSize);
    miniSectors -= used;
    miniFat = file.readUInt32LE(fatEntryOffset(miniFat));
  }
  // The writer may leave a reused start sector on an empty stream. Its
  // directory entry still exists, but it has no chain to follow.
  const directoryOffsets = [];
  for (let id = firstDirectorySector; id !== endOfChain; id = file.readUInt32LE(fatEntryOffset(id))) {
    const start = sectorOffset(id);
    for (let entry = start; entry < start + sectorSize; entry += 128) {
      directoryOffsets.push(entry);
      if (file[entry + 66] === 2 && file.readBigUInt64LE(entry + 120) === 0n) {
        file.writeUInt32LE(endOfChain, entry + 116);
      }
    }
  }

  // cfb 1.2.2 emits a degenerate all-black right-spine sibling list that
  // violates MS-CFB Section 2.6.4 Red-Black tree invariants. Rebuild each
  // storage's direct-child sibling tree as a balanced Red-Black BST in place.
  const noStream = 0xffffffff;
  const entryName = idx => {
    const off = directoryOffsets[idx];
    const byteLen = file.readUInt16LE(off + 64);
    return byteLen >= 2 ? file.subarray(off, off + byteLen - 2).toString('utf16le') : '';
  };
  const compareMscfbName = (a, b) => {
    if (a.length !== b.length) return a.length - b.length;
    const ua = a.toUpperCase(), ub = b.toUpperCase();
    for (let i = 0; i < ua.length; i++) {
      const diff = ua.charCodeAt(i) - ub.charCodeAt(i);
      if (diff !== 0) return diff;
    }
    return 0;
  };
  const rebuildTree = childIdx => {
    if (childIdx === noStream || childIdx >= directoryOffsets.length) return noStream;
    const direct = [];
    const visited = new Set();
    const stack = [childIdx];
    while (stack.length) {
      const idx = stack.pop();
      if (idx === noStream || idx >= directoryOffsets.length || visited.has(idx)) continue;
      const off = directoryOffsets[idx];
      if (file[off + 66] === 0) continue;
      visited.add(idx);
      direct.push({ idx, name: entryName(idx) });
      const left = file.readUInt32LE(off + 68);
      const right = file.readUInt32LE(off + 72);
      if (left !== noStream) stack.push(left);
      if (right !== noStream) stack.push(right);
    }
    if (!direct.length) return noStream;
    direct.sort((a, b) => compareMscfbName(a.name, b.name));
    const maxDepth = Math.floor(Math.log2(direct.length));
    const full = direct.length === (1 << (maxDepth + 1)) - 1;
    const build = (lo, hi, depth) => {
      if (lo > hi) return noStream;
      const mid = (lo + hi) >> 1;
      const idx = direct[mid].idx;
      const off = directoryOffsets[idx];
      const left = build(lo, mid - 1, depth + 1);
      const right = build(mid + 1, hi, depth + 1);
      file[off + 67] = !full && depth === maxDepth ? 0 : 1; // 0 = RED, 1 = BLACK
      file.writeUInt32LE(left, off + 68);
      file.writeUInt32LE(right, off + 72);
      return idx;
    };
    return build(0, direct.length - 1, 0);
  };
  for (let idx = 0; idx < directoryOffsets.length; idx++) {
    const off = directoryOffsets[idx];
    const type = file[off + 66];
    if (type === 5 || type === 1) {
      // Root Entry (5) or Storage (1): rebuild direct children tree.
      if (type === 5) file[off + 67] = 1;
      const child = file.readUInt32LE(off + 76);
      file.writeUInt32LE(rebuildTree(child), off + 76);
    }
  }
  return file;
}
