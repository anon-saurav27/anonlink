// Compact offline QR Code SVG generator (Byte mode, ECC Level L, Versions 1-10).
// Zero external dependencies. Supports LAN URLs up to ~271 UTF-8 bytes.
(function (global) {
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function polyMul(p, q) {
    const res = new Uint8Array(p.length + q.length - 1);
    for (let i = 0; i < p.length; i++) {
      for (let j = 0; j < q.length; j++) {
        res[i + j] ^= gfMul(p[i], q[j]);
      }
    }
    return res;
  }

  function rsGenerator(ecLen) {
    let g = new Uint8Array([1]);
    for (let i = 0; i < ecLen; i++) {
      g = polyMul(g, new Uint8Array([1, EXP[i]]));
    }
    return g;
  }

  function rsEncode(data, ecLen) {
    const gen = rsGenerator(ecLen);
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      rem.copyWithin(0, 1);
      rem[ecLen - 1] = 0;
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
    return rem;
  }

  // [dataCapBytes, ecPerBlock, blocksG1, dataPerBlockG1, blocksG2, dataPerBlockG2, alignCenters]
  // ECC Level L (versions 1..10)
  const VERSIONS = [
    null,
    [17, 7, 1, 19, 0, 0, []],
    [32, 10, 1, 34, 0, 0, [6, 18]],
    [53, 15, 1, 55, 0, 0, [6, 22]],
    [78, 20, 1, 80, 0, 0, [6, 26]],
    [106, 26, 1, 108, 0, 0, [6, 30]],
    [134, 18, 2, 68, 0, 0, [6, 34]],
    [154, 20, 2, 78, 0, 0, [6, 22, 38]],
    [192, 24, 2, 97, 0, 0, [6, 24, 42]],
    [230, 30, 2, 116, 0, 0, [6, 26, 46]],
    [271, 18, 2, 68, 2, 69, [6, 28, 50]],
  ];

  // Format strings for ECC L (01) and masks 0..7, pre-BCH + XOR 0x5412
  const FORMAT_L = [
    0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976,
  ];
  const VERSION_INFO = {
    7: 0x07c94,
    8: 0x085bc,
    9: 0x09a99,
    10: 0x0a4d3,
  };

  function toUtf8Bytes(str) {
    return new TextEncoder().encode(String(str));
  }

  function makeBitBuffer() {
    const bits = [];
    return {
      push(val, len) {
        for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
      },
      bytes() {
        const out = new Uint8Array(Math.ceil(bits.length / 8));
        for (let i = 0; i < bits.length; i++) {
          if (bits[i]) out[i >>> 3] |= 0x80 >>> (i & 7);
        }
        return out;
      },
      get length() {
        return bits.length;
      },
    };
  }

  function chooseVersion(byteLen) {
    for (let v = 1; v < VERSIONS.length; v++) {
      if (byteLen <= VERSIONS[v][0]) return v;
    }
    return VERSIONS.length - 1;
  }

  function encodeData(bytes, version) {
    const [, ecLen, b1, d1, b2, d2] = VERSIONS[version];
    const totalData = b1 * d1 + b2 * d2;
    const bb = makeBitBuffer();
    bb.push(0b0100, 4); // byte mode
    bb.push(bytes.length, version <= 9 ? 8 : 16);
    for (let i = 0; i < bytes.length; i++) bb.push(bytes[i], 8);
    const maxBits = totalData * 8;
    const term = Math.min(4, maxBits - bb.length);
    bb.push(0, term);
    while (bb.length % 8 !== 0) bb.push(0, 1);
    const raw = bb.bytes();
    const data = new Uint8Array(totalData);
    data.set(raw.subarray(0, Math.min(raw.length, totalData)));
    let padToggle = 0;
    for (let i = raw.length; i < totalData; i++) {
      data[i] = padToggle ? 0x11 : 0xec;
      padToggle ^= 1;
    }

    const blocks = [];
    const ecBlocks = [];
    let pos = 0;
    for (let i = 0; i < b1; i++) {
      const blk = data.subarray(pos, pos + d1);
      blocks.push(blk);
      ecBlocks.push(rsEncode(blk, ecLen));
      pos += d1;
    }
    for (let i = 0; i < b2; i++) {
      const blk = data.subarray(pos, pos + d2);
      blocks.push(blk);
      ecBlocks.push(rsEncode(blk, ecLen));
      pos += d2;
    }

    const maxDataLen = Math.max(d1, d2);
    const out = [];
    for (let i = 0; i < maxDataLen; i++) {
      for (const blk of blocks) if (i < blk.length) out.push(blk[i]);
    }
    for (let i = 0; i < ecLen; i++) {
      for (const ec of ecBlocks) out.push(ec[i]);
    }
    return new Uint8Array(out);
  }

  function buildMatrix(version) {
    const size = version * 4 + 17;
    const mod = Array.from({ length: size }, () => new Int8Array(size)); // 0/1
    const func = Array.from({ length: size }, () => new Uint8Array(size)); // 1 if function pattern

    function setFunc(r, c, v) {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      mod[r][c] = v ? 1 : 0;
      func[r][c] = 1;
    }

    function placeFinder(r0, c0) {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr;
          const c = c0 + dc;
          if (r < 0 || c < 0 || r >= size || c >= size) continue;
          const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const dark = inOuter && (
            dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
          );
          setFunc(r, c, dark ? 1 : 0);
        }
      }
    }

    placeFinder(0, 0);
    placeFinder(0, size - 7);
    placeFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, (i & 1) === 0 ? 1 : 0);
      setFunc(i, 6, (i & 1) === 0 ? 1 : 0);
    }

    // Alignment patterns
    const centers = VERSIONS[version][6];
    for (const r of centers) {
      for (const c of centers) {
        if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setFunc(r + dr, c + dc, dark ? 1 : 0);
          }
        }
      }
    }

    // Dark module
    setFunc(size - 8, 8, 1);

    // Reserve format info cells
    for (let i = 0; i < 9; i++) {
      if (i !== 6) {
        func[8][i] = 1;
        func[i][8] = 1;
      }
    }
    for (let i = 0; i < 8; i++) {
      func[8][size - 1 - i] = 1;
      func[size - 1 - i][8] = 1;
    }

    // Version info (v >= 7)
    if (version >= 7 && VERSION_INFO[version]) {
      const info = VERSION_INFO[version];
      for (let i = 0; i < 18; i++) {
        const bit = (info >>> i) & 1;
        const r = Math.floor(i / 3);
        const c = size - 11 + (i % 3);
        setFunc(r, c, bit);
        setFunc(c, r, bit);
      }
    }

    return { size, mod, func };
  }

  function placeData(mat, codewords) {
    const { size, mod, func } = mat;
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          if (func[r][c]) continue;
          let bit = 0;
          if (bitIdx < totalBits) {
            bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          mod[r][c] = bit;
        }
      }
      upward = !upward;
    }
  }

  function applyFormat(mat, mask) {
    const { size, mod } = mat;
    const bits = FORMAT_L[mask];
    const coords1 = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    for (let i = 0; i < 15; i++) {
      const bit = (bits >>> i) & 1;
      mod[coords1[i][0]][coords1[i][1]] = bit;
    }
    for (let i = 0; i < 7; i++) {
      mod[size - 1 - i][8] = (bits >>> i) & 1;
    }
    for (let i = 7; i < 15; i++) {
      mod[8][size - 15 + i] = (bits >>> i) & 1;
    }
  }

  function maskFn(mask, r, c) {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    }
  }

  function penalty(mat) {
    const { size, mod } = mat;
    let score = 0;
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (mod[r][c] === mod[r][c - 1]) run++;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (mod[r][c] === mod[r - 1][c]) run++;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const s = mod[r][c] + mod[r][c + 1] + mod[r + 1][c] + mod[r + 1][c + 1];
        if (s === 0 || s === 4) score += 3;
      }
    }
    return score;
  }

  function renderQrSvg(text, sizePx = 180) {
    const bytes = toUtf8Bytes(text || '');
    const version = chooseVersion(bytes.length);
    const codewords = encodeData(bytes, version);

    let bestMat = null;
    let bestScore = Infinity;

    for (let mask = 0; mask < 8; mask++) {
      const mat = buildMatrix(version);
      placeData(mat, codewords);
      for (let r = 0; r < mat.size; r++) {
        for (let c = 0; c < mat.size; c++) {
          if (!mat.func[r][c] && maskFn(mask, r, c)) {
            mat.mod[r][c] ^= 1;
          }
        }
      }
      applyFormat(mat, mask);
      const s = penalty(mat);
      if (s < bestScore) {
        bestScore = s;
        bestMat = mat;
      }
    }

    const quiet = 2;
    const total = bestMat.size + quiet * 2;
    let paths = '';
    for (let r = 0; r < bestMat.size; r++) {
      for (let c = 0; c < bestMat.size; c++) {
        if (bestMat.mod[r][c]) {
          paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
        }
      }
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="QR code for ${String(text).replace(/"/g, '&quot;')}"><rect width="${total}" height="${total}" fill="#FFFFFF"/><path d="${paths}" fill="#12161C"/></svg>`;
  }

  global.AnonLinkQR = { renderSvg: renderQrSvg };
})(window);
