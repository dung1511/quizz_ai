import assert from 'node:assert/strict';
import test from 'node:test';
import { processDocument } from './documentProcessor';

test('document processor creates bounded source chunks with section and page metadata', async (t) => {
  const originalApiKey = process.env.GEMINI_API_KEY;
  const originalApiKey1 = process.env.GEMINI_API_KEY1;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY1;
  t.after(() => {
    if (originalApiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalApiKey;
    if (originalApiKey1 === undefined) delete process.env.GEMINI_API_KEY1;
    else process.env.GEMINI_API_KEY1 = originalApiKey1;
  });

  const sectionOneText = 'Hàm số mô tả quan hệ giữa các đại lượng trong một tập xác định. '.repeat(60);
  const sectionTwoText = 'Đồ thị biểu diễn các điểm tương ứng với giá trị của hàm số. '.repeat(60);
  const rawText = [
    'Chương 1 – Đại số',
    '1.1 Hàm số',
    sectionOneText,
    '1.2 Đồ thị',
    sectionTwoText,
  ].join('\n');

  const document = await processDocument(rawText, 'dai-so.txt', 'txt', '1 KB');
  const sectionOneChunks = document.chunks.filter((chunk) => chunk.sectionTitle.startsWith('1.1'));
  const sectionTwoChunks = document.chunks.filter((chunk) => chunk.sectionTitle.startsWith('1.2'));

  assert.ok(document.chunks.length > 2);
  assert.ok(document.chunks.every((chunk) => chunk.content.length <= 1200));
  assert.ok(sectionOneChunks.length > 0);
  assert.ok(sectionTwoChunks.length > 0);
  assert.ok(document.chunks.some((chunk) => chunk.pageNumber > 1));
  assert.ok(
    document.chunks.every((chunk) => document.rawText.includes(chunk.content))
  );
});
