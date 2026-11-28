import assert from 'node:assert/strict';
import test from 'node:test';
import { DocumentChunk, DocumentSource } from '../src/types';
import { generateExamWithAI, validateGeneratedQuestion } from './questionGenerator';

test('strict generation fills unmatched fallback questions with distinct grounded variants', async (t) => {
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

  const chapterTitle = 'Chương 1 – Nội dung';
  const chunks = Array.from({ length: 10 }, (_, index) => ({
    id: `chunk-${index + 1}`,
    documentId: 'doc-1',
    chapterId: 'chapter-1',
    chapterTitle,
    sectionId: 'section-1',
    sectionTitle: '1.1 Nội dung',
    pageNumber: 1,
    content: `Khái niệm ${index + 1} trình bày một nội dung quan trọng được nêu trực tiếp trong tài liệu học tập.`,
  }));
  const document: DocumentSource = {
    id: 'doc-1',
    title: 'Tài liệu',
    fileName: 'tai-lieu.txt',
    fileType: 'txt',
    fileSize: '1 KB',
    pageCount: 1,
    status: 'READY',
    rawText: chunks.map((chunk) => chunk.content).join('\n\n'),
    chapters: [
      {
        id: 'chapter-1',
        chapterNumber: 1,
        title: chapterTitle,
        pageStart: 1,
        pageEnd: 1,
        sections: [],
      },
    ],
    chunks,
    knowledgeUnits: chunks.map((chunk, index) => ({
      id: `ku-${index + 1}`,
      documentId: 'doc-1',
      chapter: chapterTitle,
      section: '1.1 Nội dung',
      name: `Chủ đề ${index + 1}`,
      type: 'concept',
      description: chunk.content,
      importance: 'core',
      sourceChunkId: chunk.id,
      sourceText:
        index === 9
          ? 'Trích dẫn này hoàn toàn không tồn tại trong nội dung tài liệu.'
          : chunk.content,
      pageNumber: 1,
    })),
  };

  const result = await generateExamWithAI({
    document,
    numQuestions: 10,
    difficulty: 'easy',
  });

  assert.equal(result.questions.length, 10);
  assert.equal(result.questions.every((question) => Boolean(question.source.sourceChunkId)), true);
  assert.equal(new Set(result.questions.map((question) => question.questionText)).size, 10);
  for (const question of result.questions) {
    const correctOption = question.options.find((option) => option.key === question.correctAnswer);
    assert.ok(correctOption);
    assert.doesNotMatch(correctOption.text, /(?:\.{2,}|…)\s*$/u);
    assert.equal(
      question.options
        .filter((option) => option.key !== question.correctAnswer)
        .some((option) => /không\s+bắt\s+buộc\s+tuân\s+theo|không\s+có\s+bất\s+kỳ/i.test(option.text)),
      false
    );
    const normalizedQuote = question.source.sourceText.toLowerCase().replace(/\s+/g, ' ').trim();
    const normalizedAnswer = correctOption.text.toLowerCase().replace(/\s+/g, ' ').trim();
    assert.equal(normalizedAnswer.length > 50 && normalizedQuote.includes(normalizedAnswer), false);
  }
});

test('generated question validation rejects truncated answers, junk distractors, and false quotes', () => {
  const chunk: DocumentChunk = {
    id: 'chunk-1',
    documentId: 'doc-1',
    chapterId: 'chapter-1',
    chapterTitle: 'Chương 1 – Sinh học',
    sectionId: 'section-1',
    sectionTitle: '1.1 Quang hợp',
    pageNumber: 2,
    content:
      'Trong quang hợp, diệp lục hấp thụ năng lượng ánh sáng và truyền năng lượng này cho các phản ứng hóa học.',
  };
  const validQuestion = {
    questionText: 'Chất nào hấp thụ năng lượng ánh sáng trong quang hợp?',
    options: [
      { key: 'A', text: 'Diệp lục hấp thụ ánh sáng.' },
      { key: 'B', text: 'Lớp biểu bì bảo vệ mô lá.' },
      { key: 'C', text: 'Mạch gỗ vận chuyển nước.' },
      { key: 'D', text: 'Khí khổng điều tiết trao đổi khí.' },
    ],
    correctAnswer: 'A',
    explanation: 'Diệp lục hấp thụ năng lượng ánh sáng để phục vụ các phản ứng quang hợp.',
    difficulty: 'easy',
    topic: 'Quang hợp',
    source_chunk_id: chunk.id,
    source_quote: chunk.content,
    tikz_code: null,
  };

  assert.equal(validateGeneratedQuestion(validQuestion, [chunk]).valid, true);

  const truncated = {
    ...validQuestion,
    options: [
      { key: 'A', text: 'Diệp lục hấp thụ năng lượng...' },
      ...validQuestion.options.slice(1),
    ],
  };
  assert.match(validateGeneratedQuestion(truncated, [chunk]).reason || '', /cắt cụt/);

  const junkDistractor = {
    ...validQuestion,
    options: [
      validQuestion.options[0],
      { key: 'B', text: 'Không bắt buộc tuân theo bất kỳ nguyên tắc nào.' },
      ...validQuestion.options.slice(2),
    ],
  };
  assert.match(validateGeneratedQuestion(junkDistractor, [chunk]).reason || '', /rác/);

  const falseQuote = {
    ...validQuestion,
    source_quote: 'Một nội dung không hề xuất hiện trong đoạn tài liệu này.',
  };
  assert.match(validateGeneratedQuestion(falseQuote, [chunk]).reason || '', /không nằm nguyên văn/);
});

test('grounding accepts copied content with a warning and allows short question and answer text', () => {
  const chunk: DocumentChunk = {
    id: 'chunk-short',
    documentId: 'doc-1',
    chapterId: 'chapter-1',
    chapterTitle: 'Chương 1 – Sinh học',
    sectionId: 'section-1',
    sectionTitle: '1.1 Quang hợp',
    pageNumber: 2,
    content:
      'Trong quang hợp, diệp lục hấp thụ năng lượng ánh sáng và truyền năng lượng này cho các phản ứng hóa học.',
  };
  const question = {
    questionText: 'ATP là gì?',
    options: [
      { key: 'A', text: 'là' },
      { key: 'B', text: 'Màng tế bào' },
      { key: 'C', text: 'Mạch gỗ' },
      { key: 'D', text: 'Khí khổng' },
    ],
    correctAnswer: 'A',
    explanation: 'Đáp án ngắn hợp lệ.',
    difficulty: 'easy',
    topic: 'Quang hợp',
    source_chunk_id: chunk.id,
    source_quote: chunk.content,
  };

  assert.equal(validateGeneratedQuestion(question, [chunk]).valid, true);
  assert.equal(
    validateGeneratedQuestion(
      { ...question, questionText: 'ATP?' },
      [chunk]
    ).valid,
    false
  );
  assert.equal(
    validateGeneratedQuestion(
      { ...question, questionText: chunk.content },
      [chunk]
    ).valid,
    true
  );
});

test('source quote matching tolerates punctuation and paraphrase while storing the original chunk', () => {
  const chunk: DocumentChunk = {
    id: 'chunk-fuzzy',
    documentId: 'doc-1',
    chapterId: 'chapter-1',
    chapterTitle: 'Chương 1 – Sinh học',
    sectionId: 'section-1',
    sectionTitle: '1.1 Quang hợp',
    pageNumber: 2,
    content:
      'Trong quang hợp, diệp lục hấp thụ năng lượng ánh sáng và truyền năng lượng này cho các phản ứng hóa học.',
  };
  const question = {
    questionText: 'Chất nào hấp thụ ánh sáng trong quang hợp?',
    options: [
      { key: 'A', text: 'Diệp lục hấp thụ ánh sáng.' },
      { key: 'B', text: 'Lớp biểu bì bảo vệ mô lá.' },
      { key: 'C', text: 'Mạch gỗ vận chuyển nước.' },
      { key: 'D', text: 'Khí khổng điều tiết trao đổi khí.' },
    ],
    correctAnswer: 'A',
    explanation: 'Diệp lục hấp thụ năng lượng ánh sáng để phục vụ các phản ứng quang hợp.',
    difficulty: 'easy',
    topic: 'Quang hợp',
    source_chunk_id: chunk.id,
    source_quote:
      'Diep luc hap thu nang luong anh sang va truyen nang luong cho phan ung hoa hoc!',
    tikz_code: null,
  };

  const result = validateGeneratedQuestion(question, [chunk]);
  assert.equal(result.valid, true);
  assert.equal(result.sourceQuote, chunk.content);
});

test('generation returns source-grounded questions and a warning instead of throwing when incomplete', async (t) => {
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

  const chapterTitle = 'Chương 1 – Trao đổi chất';
  const sourceText =
    'Quá trình trao đổi chất giúp tế bào tiếp nhận các chất cần thiết, chuyển hóa năng lượng và loại bỏ sản phẩm không cần thiết.';
  const document: DocumentSource = {
    id: 'doc-partial',
    title: 'Tài liệu trao đổi chất',
    fileName: 'trao-doi-chat.txt',
    fileType: 'txt',
    fileSize: '1 KB',
    pageCount: 1,
    status: 'READY',
    rawText: sourceText,
    chapters: [
      {
        id: 'chapter-partial',
        chapterNumber: 1,
        title: chapterTitle,
        pageStart: 1,
        pageEnd: 1,
        sections: [],
      },
    ],
    chunks: [
      {
        id: 'chunk-partial',
        documentId: 'doc-partial',
        chapterId: 'chapter-partial',
        chapterTitle,
        sectionId: 'section-1',
        sectionTitle: '1.1 Tổng quan',
        pageNumber: 1,
        content: sourceText,
      },
    ],
    knowledgeUnits: [
      {
        id: 'ku-partial',
        documentId: 'doc-partial',
        chapter: chapterTitle,
        section: '1.1 Tổng quan',
        name: 'Quá trình trao đổi chất tế bào',
        type: 'process',
        description: sourceText,
        importance: 'core',
        sourceChunkId: 'chunk-partial',
        sourceText,
        pageNumber: 1,
      },
    ],
  };

  const result = await generateExamWithAI({
    document,
    numQuestions: 10,
    difficulty: 'easy',
  });

  assert.ok(result.questions.length > 0);
  assert.ok(result.questions.length < 10);
  assert.equal(
    result.warning,
    `Hệ thống đã tạo thành công ${result.questions.length}/10 câu hỏi từ tài liệu (do một số đoạn văn bản không đủ dữ liệu để tạo câu hỏi chất lượng).`
  );
  assert.equal(result.matrix.grandTotal, result.questions.length);
});
