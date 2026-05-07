// Inline magic-byte verification — avoids extra dep.
// Returns true if the leading bytes match the expected MIME signature.
export function matchesMagicBytes(buf: Uint8Array, expectedMime: string): boolean {
  if (!buf || buf.length < 4) return false;

  switch (expectedMime) {
    case 'image/jpeg':
      // FF D8 FF
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case 'image/png':
      // 89 50 4E 47 0D 0A 1A 0A
      return (
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        (buf.length < 8 ||
          (buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a))
      );
    case 'image/webp':
      // 'RIFF' .... 'WEBP'
      if (buf.length < 12) return false;
      return (
        buf[0] === 0x52 && // R
        buf[1] === 0x49 && // I
        buf[2] === 0x46 && // F
        buf[3] === 0x46 && // F
        buf[8] === 0x57 && // W
        buf[9] === 0x45 && // E
        buf[10] === 0x42 && // B
        buf[11] === 0x50 // P
      );
    case 'image/gif':
      // 'GIF87a' or 'GIF89a'
      if (buf.length < 6) return false;
      return (
        buf[0] === 0x47 &&
        buf[1] === 0x49 &&
        buf[2] === 0x46 &&
        buf[3] === 0x38 &&
        (buf[4] === 0x37 || buf[4] === 0x39) &&
        buf[5] === 0x61
      );
    case 'application/pdf':
      // '%PDF-'
      return (
        buf[0] === 0x25 &&
        buf[1] === 0x50 &&
        buf[2] === 0x44 &&
        buf[3] === 0x46 &&
        (buf.length < 5 || buf[4] === 0x2d)
      );
    default:
      return false;
  }
}
