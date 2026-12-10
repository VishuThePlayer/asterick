/** Resume file -> plain text, locally (Groq can't read PDFs). PDF via pdf.js, DOCX via mammoth. */
export async function extractResumeText(bytes: Uint8Array, fileName: string, mime: string): Promise<string> {
  const lower = fileName.toLowerCase();
  if (mime === 'application/pdf' || lower.endsWith('.pdf')) {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const document = await pdfjs.getDocument({ data: bytes, useSystemFonts: true }).promise;
    const pages: string[] = [];
    for (let index = 1; index <= document.numPages; index++) {
      const page = await document.getPage(index);
      const content = await page.getTextContent();
      // Rebuild lines from y-positions so bullets stay on their own lines.
      let lastY: number | null = null;
      let line = '';
      const lines: string[] = [];
      for (const item of content.items as Array<{ str?: string; transform?: number[] }>) {
        const y = item.transform?.[5] ?? 0;
        if (lastY !== null && Math.abs(y - lastY) > 2) { lines.push(line.trim()); line = ''; }
        line += `${item.str ?? ''} `;
        lastY = y;
      }
      if (line.trim()) lines.push(line.trim());
      pages.push(lines.join('\n'));
    }
    return pages.join('\n\n').replace(/[ \t]+/g, ' ').trim();
  }
  if (lower.endsWith('.docx') || mime.includes('officedocument.wordprocessingml')) {
    const mammoth = await import('mammoth');
    const result = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    return result.value.trim();
  }
  return new TextDecoder().decode(bytes).trim();
}
