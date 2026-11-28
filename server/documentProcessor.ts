import { DocumentChapter, DocumentSection, DocumentChunk, KnowledgeUnit, DocumentSource } from '../src/types';
import { AI_MODEL, callGeminiWithRetry, getGeminiClient } from './geminiClient';
import { normalizeVietnameseText, isBinaryZipOrDocx } from './documentExtractor';

export interface ProcessDocumentResult {
  document: DocumentSource;
}

export async function processDocument(
  rawText: string,
  fileName: string = 'TaiLieu.pdf',
  fileType: 'pdf' | 'docx' | 'txt' = 'pdf',
  fileSize: string = '2.4 MB'
): Promise<DocumentSource> {
  const documentId = `doc-${Date.now()}`;

  // Check if content is raw binary DOCX/ZIP
  if (isBinaryZipOrDocx(rawText)) {
    throw new Error(
      'Nội dung tài liệu chứa mã nhị phân PK / [Content_Types].xml của file nén DOCX. Tài liệu phải được trích xuất qua bộ giải mã DOCX chuyên dụng (mammoth), không thể xử lý dưới dạng text nhị phân thô.'
    );
  }

  const cleanedText = normalizeVietnameseText(rawText);

  // Try Gemini AI structure analysis if API key is available
  const aiResult = await tryAIStructureAnalysis(cleanedText, fileName);

  let chapters: DocumentChapter[] = [];
  let knowledgeUnits: KnowledgeUnit[] = [];

  if (aiResult && aiResult.chapters && aiResult.chapters.length > 0) {
    chapters = aiResult.chapters;
    knowledgeUnits = aiResult.knowledgeUnits || [];
  } else {
    // Deterministic Rule-Based Structure Detection
    const detected = detectStructureRuleBased(cleanedText, documentId);
    chapters = detected.chapters;
    knowledgeUnits = detected.knowledgeUnits;
  }

  // Create indexed Chunks (Source Index)
  const chunks = buildSourceIndex(documentId, cleanedText, chapters);

  // Calculate approximate page count
  const estimatedPages = Math.max(1, Math.ceil(cleanedText.length / 1600));

  return {
    id: documentId,
    title: fileName.replace(/\.[^/.]+$/, '').replace(/_/g, ' '),
    fileName,
    fileType,
    fileSize,
    pageCount: estimatedPages,
    status: 'READY',
    rawText: cleanedText,
    chapters,
    chunks,
    knowledgeUnits,
  };
}

function cleanText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[ ]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Deterministic structure detection for documents
 */
function detectStructureRuleBased(text: string, documentId: string): {
  chapters: DocumentChapter[];
  knowledgeUnits: KnowledgeUnit[];
} {
  const lines = text.split('\n');
  const chapters: DocumentChapter[] = [];
  const knowledgeUnits: KnowledgeUnit[] = [];

  let currentChapter: DocumentChapter | null = null;
  let currentSection: DocumentSection | null = null;
  let currentChapterLines: string[] = [];
  let chapterIndex = 0;

  // Chapter patterns in Vietnamese
  const chapterRegex = /^(?:Chương|CHƯƠNG|Bài|BÀI|Phần|PHẦN)\s+(\d+|[IVXLCDM]+)[\s:.\-–—]+(.*)$/i;
  // Enhanced section patterns: supports 1.1, 1., I., A., or Part headers
  const sectionRegex = /^(?:(\d+\.\d+(?:\.\d+)?)|(\d+)\.|\(([a-zA-Z\d]+)\)|([IVXLCDM]+)\.)\s*[:.\-–—]?\s*(.+)$/;
  // Bullet point with concept: definition
  const bulletConceptRegex = /^[-*•]\s*([A-ZÀ-Ỵa-zà-ỹ0-9\s/()_-]{3,50}?):\s*(.+)$/;
  // In-text definition pattern
  const definitionRegex = /([A-ZÀ-Ỵ][A-ZÀ-Ỵa-zà-ỹ0-9\s/()_-]{2,45}?)\s+(?:là|được định nghĩa là|chính là|được hiểu là)\s+([^.?!]+[.?!])/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    const chapterMatch = line.match(chapterRegex);
    if (chapterMatch) {
      if (currentChapter) {
        currentChapter.pageEnd = Math.max(currentChapter.pageStart, Math.ceil(i / 45) + 1);
        chapters.push(currentChapter);
      }
      chapterIndex++;
      const chapNum = parseInt(chapterMatch[1], 10) || chapterIndex;
      const chapTitle = `Chương ${chapNum} – ${chapterMatch[2].trim() || 'Nội dung trọng tâm'}`;
      const pageStart = Math.max(1, Math.ceil(i / 45));

      currentChapter = {
        id: `chap-${chapNum}-${chapterIndex}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        chapterNumber: chapNum,
        title: chapTitle,
        pageStart,
        pageEnd: pageStart + 5,
        sections: [],
      };
      currentSection = null;
      continue;
    }

    const sectionMatch = line.match(sectionRegex);
    if (sectionMatch && currentChapter) {
      const secNum = sectionMatch[1] || `${currentChapter.chapterNumber}.${sectionMatch[2] || sectionMatch[4] || currentChapter.sections.length + 1}`;
      const rawSecTitle = (sectionMatch[5] || '').trim();
      const secTitle = cleanConceptName(rawSecTitle);
      const page = Math.max(1, Math.ceil(i / 45));

      currentSection = {
        id: `sec-${secNum.replace(/[^a-zA-Z0-9]/g, '_')}-${chapterIndex}-${currentChapter.sections.length + 1}`,
        chapterId: currentChapter.id,
        sectionNumber: secNum,
        title: secTitle,
        page,
        summary: lines.slice(i + 1, i + 3).join(' ').trim(),
      };
      currentChapter.sections.push(currentSection);

      // Extract Knowledge Unit from this section
      const kuText = lines.slice(i + 1, i + 4).join(' ').trim() || rawSecTitle;
      knowledgeUnits.push({
        id: `ku-${knowledgeUnits.length + 1}`,
        documentId,
        chapter: currentChapter.title,
        section: `${secNum} ${secTitle}`,
        name: secTitle,
        type: determineKuType(secTitle, kuText),
        description: kuText.slice(0, 160).replace(/\.$/, '') + '.',
        importance: determineImportance(secTitle),
        sourceChunkId: `chunk-${chapterIndex}-${currentChapter.sections.length}`,
        sourceText: kuText,
        pageNumber: page,
      });

      // Also check if the following lines contain in-text definition concepts
      const defMatch = kuText.match(definitionRegex);
      if (defMatch && defMatch[1].trim() !== secTitle) {
        const subConceptName = cleanConceptName(defMatch[1]);
        if (subConceptName.length >= 3 && !knowledgeUnits.some((k) => k.name === subConceptName)) {
          knowledgeUnits.push({
            id: `ku-${knowledgeUnits.length + 1}`,
            documentId,
            chapter: currentChapter.title,
            section: `${secNum} ${secTitle}`,
            name: subConceptName,
            type: 'definition',
            description: `${subConceptName} là ${defMatch[2].trim()}`.slice(0, 160),
            importance: 'core',
            sourceChunkId: `chunk-${chapterIndex}-${currentChapter.sections.length}`,
            sourceText: defMatch[0],
            pageNumber: page,
          });
        }
      }
      continue;
    }

    // Check for bullet point concepts inside a chapter even without numbered section
    const bulletMatch = line.match(bulletConceptRegex);
    if (bulletMatch && currentChapter) {
      const bulletConceptName = cleanConceptName(bulletMatch[1]);
      const bulletDesc = bulletMatch[2].trim();
      const page = Math.max(1, Math.ceil(i / 45));

      if (bulletConceptName.length >= 3 && !knowledgeUnits.some((k) => k.name === bulletConceptName)) {
        knowledgeUnits.push({
          id: `ku-${knowledgeUnits.length + 1}`,
          documentId,
          chapter: currentChapter.title,
          section: currentSection ? `${currentSection.sectionNumber} ${currentSection.title}` : currentChapter.title,
          name: bulletConceptName,
          type: determineKuType(bulletConceptName, bulletDesc),
          description: bulletDesc.slice(0, 160),
          importance: 'important',
          sourceChunkId: `chunk-b-${knowledgeUnits.length + 1}`,
          sourceText: line,
          pageNumber: page,
        });
      }
    }
  }

  if (currentChapter) {
    currentChapter.pageEnd = Math.max(currentChapter.pageStart, Math.ceil(lines.length / 45) + 1);
    chapters.push(currentChapter);
  }

  // Ensure every chapter has at least 1-2 sections and knowledge units
  chapters.forEach((chap, cIdx) => {
    const existingKus = knowledgeUnits.filter((k) => k.chapter === chap.title);
    if (existingKus.length === 0) {
      // Extract from raw lines around this chapter
      const sliceStart = Math.max(0, (chap.pageStart - 1) * 45);
      const sliceEnd = Math.min(lines.length, chap.pageEnd * 45);
      const chapLines = lines.slice(sliceStart, sliceEnd).filter((l) => l.trim().length > 15);

      const defaultConcepts = chapLines.slice(0, 3).map((l, lIdx) => {
        const words = l.trim().split(/\s+/);
        const name = cleanConceptName(words.slice(0, 5).join(' '));
        return {
          name: name || `Trọng tâm ${chap.chapterNumber}.${lIdx + 1}`,
          text: l.trim(),
        };
      });

      if (defaultConcepts.length === 0) {
        defaultConcepts.push({
          name: cleanConceptName(chap.title.replace(/^Chương\s+\d+[\s:–—]+/, '')),
          text: chap.title,
        });
      }

      defaultConcepts.forEach((c, cSubIdx) => {
        const secNum = `${chap.chapterNumber}.${cSubIdx + 1}`;
        if (chap.sections.length <= cSubIdx) {
          chap.sections.push({
            id: `sec-auto-${chap.chapterNumber}_${cSubIdx + 1}`,
            chapterId: chap.id,
            sectionNumber: secNum,
            title: c.name,
            page: chap.pageStart,
            summary: c.text.slice(0, 120),
          });
        }

        knowledgeUnits.push({
          id: `ku-auto-${knowledgeUnits.length + 1}`,
          documentId,
          chapter: chap.title,
          section: `${secNum} ${c.name}`,
          name: c.name,
          type: determineKuType(c.name, c.text),
          description: c.text.slice(0, 160),
          importance: 'core',
          sourceChunkId: `chunk-auto-${chap.chapterNumber}-${cSubIdx + 1}`,
          sourceText: c.text,
          pageNumber: chap.pageStart,
        });
      });
    }
  });

  // Fallback: If document didn't have explicit "Chương" markers, synthesize 3-4 semantic chapters
  if (chapters.length === 0) {
    const totalLines = lines.length;
    const chunkSize = Math.max(1, Math.floor(totalLines / 3));

    const defaultTitles = [
      'Chương 1 – Tổng quan & Cơ sở lý thuyết',
      'Chương 2 – Các khái niệm & Nguyên lý trọng tâm',
      'Chương 3 – Quy trình & Ứng dụng thực tiễn',
    ];

    for (let c = 0; c < 3; c++) {
      const sliceStart = c * chunkSize;
      const sliceEnd = c === 2 ? totalLines : (c + 1) * chunkSize;
      const sliceLines = lines.slice(sliceStart, sliceEnd).filter((l) => l.trim().length > 0);
      const pageStart = c * 4 + 1;

      const chapId = `chap-auto-${c + 1}`;
      const firstLineHeader = sliceLines[0] ? sliceLines[0].slice(0, 40) : `Phần ${c + 1}`;
      const title = `${defaultTitles[c]} (${firstLineHeader})`;

      const section: DocumentSection = {
        id: `sec-auto-${c + 1}_1`,
        chapterId: chapId,
        sectionNumber: `${c + 1}.1`,
        title: `Nội dung cốt lõi ${c + 1}`,
        page: pageStart,
        summary: sliceLines.slice(0, 2).join(' ').slice(0, 120),
      };

      chapters.push({
        id: chapId,
        chapterNumber: c + 1,
        title,
        pageStart,
        pageEnd: pageStart + 3,
        sections: [section],
      });

      const sampleKuText = sliceLines.slice(0, 3).join(' ') || title;
      knowledgeUnits.push({
        id: `ku-auto-${c + 1}`,
        documentId,
        chapter: title,
        section: `${c + 1}.1 Nội dung cốt lõi`,
        name: firstLineHeader || `Chủ điểm ${c + 1}`,
        type: 'concept',
        description: sampleKuText.slice(0, 150),
        importance: 'core',
        sourceChunkId: `chunk-auto-${c + 1}`,
        sourceText: sampleKuText,
        pageNumber: pageStart,
      });
    }
  }

  // Deduplicate chapters by chapterNumber or normalized title
  const deduplicatedChapters: DocumentChapter[] = [];
  const seenChapKeys = new Set<string>();

  for (const chap of chapters) {
    const key = `${chap.chapterNumber}-${chap.title.trim().toLowerCase()}`;
    if (!seenChapKeys.has(key)) {
      seenChapKeys.add(key);
      deduplicatedChapters.push(chap);
    } else {
      // If repeated (e.g. TOC vs body), merge sections or keep richer one
      const existing = deduplicatedChapters.find(
        (c) => `${c.chapterNumber}-${c.title.trim().toLowerCase()}` === key
      );
      if (existing) {
        if (chap.sections.length > existing.sections.length) {
          existing.sections = chap.sections;
          existing.pageEnd = Math.max(existing.pageEnd, chap.pageEnd);
        } else if (chap.sections.length > 0) {
          existing.sections.push(...chap.sections);
        }
      }
    }
  }

  // Ensure 100% unique IDs across all chapters
  const finalChapters = deduplicatedChapters.map((c, idx) => ({
    ...c,
    id: `chap-${c.chapterNumber || idx + 1}-${idx + 1}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
  }));

  return { chapters: finalChapters, knowledgeUnits };
}

function determineKuType(title: string, text: string): KnowledgeUnit['type'] {
  const lower = (title + ' ' + text).toLowerCase();
  if (lower.includes('định nghĩa') || lower.includes('là gì') || lower.includes('khái niệm')) return 'definition';
  if (lower.includes('nguyên lý') || lower.includes('định luật') || lower.includes('quy luật')) return 'principle';
  if (lower.includes('quy trình') || lower.includes('các bước') || lower.includes('quá trình')) return 'process';
  if (lower.includes('công thức') || lower.includes('tính toán')) return 'formula';
  if (lower.includes('quy tắc') || lower.includes('chuẩn')) return 'rule';
  if (lower.includes('so sánh') || lower.includes('khác biệt') || lower.includes('phân biệt')) return 'comparison';
  return 'concept';
}

function determineImportance(title: string): KnowledgeUnit['importance'] {
  const lower = title.toLowerCase();
  if (lower.includes('cơ bản') || lower.includes('tổng quan') || lower.includes('cốt lõi') || lower.includes('nền tảng')) {
    return 'core';
  }
  if (lower.includes('chi tiết') || lower.includes('phụ lục') || lower.includes('mở rộng')) {
    return 'supplementary';
  }
  return 'important';
}

export function cleanConceptName(raw: string): string {
  if (!raw) return 'Khái niệm trọng tâm';
  let s = raw.trim()
    .replace(/^[-*•\d.\s:–—]+/, '')
    .replace(/[:.\-–—]+$/, '')
    .trim();
  s = s.replace(/^(?:Các\s+khái\s+niệm\s+cơ\s+bản\s+về|Khái\s+niệm\s+cơ\s+bản\s+về|Khái\s+niệm\s+về|Khái\s+niệm\s+và|Tìm\s+hiểu\s+về|Tổng\s+quan\s+về|Nội\s+dung\s+về)\s+/i, '');
  s = s.trim();
  if (s.length > 55) {
    s = s.slice(0, 52) + '...';
  }
  if (!s || s.toLowerCase() === 'đơn vị kiến thức') {
    return 'Kiến thức cốt lõi';
  }
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Builds the Source Index: assigns chunks with chapterId, sectionId, pageNumber
 */
function buildSourceIndex(
  documentId: string,
  rawText: string,
  chapters: DocumentChapter[]
): DocumentChunk[] {
  const maxChunkLength = 1200;
  const chunks: DocumentChunk[] = [];
  const lines = rawText.split('\n');
  let currentChapter = chapters[0];
  let currentSection = currentChapter?.sections[0];
  let position = 0;
  let activeBlock:
    | {
        text: string;
        start: number;
        chapter: DocumentChapter;
        section: DocumentSection;
      }
    | undefined;

  const defaultChapter: DocumentChapter = {
    id: 'chap-1',
    chapterNumber: 1,
    title: 'Chương 1',
    pageStart: 1,
    pageEnd: 1,
    sections: [],
  };
  const defaultSection: DocumentSection = {
    id: 'sec-default',
    chapterId: defaultChapter.id,
    sectionNumber: '1.1',
    title: 'Khái quát chung',
    page: 1,
  };

  const flushBlock = () => {
    if (!activeBlock) return;
    for (const segment of splitSourceParagraph(activeBlock.text, maxChunkLength)) {
      const startPosition = activeBlock.start + segment.start;
      chunks.push({
        id: `chunk-${chunks.length + 1}`,
        documentId,
        chapterId: activeBlock.chapter.id,
        chapterTitle: activeBlock.chapter.title,
        sectionId: activeBlock.section.id,
        sectionTitle: `${activeBlock.section.sectionNumber} ${activeBlock.section.title}`,
        pageNumber: Math.max(1, Math.floor(startPosition / 1600) + 1),
        content: segment.content,
        startPosition,
        endPosition: startPosition + segment.content.length,
      });
    }
    activeBlock = undefined;
  };

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const lineStart = position;
    position += line.length + (lineIndex < lines.length - 1 ? 1 : 0);
    const trimmedLine = line.trim();
    if (!trimmedLine) {
      flushBlock();
      continue;
    }

    const normalizedLine = normalizeHeading(trimmedLine);
    const pageNumber = Math.max(1, Math.floor(lineStart / 1600) + 1);
    const chapterHeading = trimmedLine.match(/^(?:chương|bài|phần)\s+(\d+)/i);
    const headingChapter = chapters.find(
      (chapter) =>
        normalizeHeading(chapter.title) &&
        normalizedLine.startsWith(normalizeHeading(chapter.title))
    );
    const numberedChapter = chapterHeading
      ? chapters.find((chapter) => chapter.chapterNumber === Number(chapterHeading[1]))
      : undefined;
    const pageChapter = chapters
      .filter((chapter) => chapter.pageStart <= pageNumber)
      .sort((left, right) => right.pageStart - left.pageStart)[0];

    if (headingChapter || numberedChapter) {
      currentChapter = headingChapter || numberedChapter;
      currentSection = currentChapter?.sections[0];
    } else if (pageChapter && pageChapter.id !== currentChapter?.id) {
      currentChapter = pageChapter;
      currentSection = currentChapter.sections
        .filter((section) => section.page <= pageNumber)
        .sort((left, right) => right.page - left.page)[0] || currentChapter.sections[0];
    }

    const headingSection = currentChapter?.sections.find((section) => {
      const sectionNumber = normalizeHeading(section.sectionNumber);
      return sectionNumber && (normalizedLine === sectionNumber || normalizedLine.startsWith(`${sectionNumber} `));
    });
    if (headingSection) {
      currentSection = headingSection;
    } else if (currentChapter) {
      const pageSection = currentChapter.sections
        .filter((section) => section.page <= pageNumber)
        .sort((left, right) => right.page - left.page)[0];
      if (pageSection && (!currentSection || pageSection.page > currentSection.page)) {
        currentSection = pageSection;
      }
    }

    const chapter = currentChapter || defaultChapter;
    const section = currentSection || defaultSection;
    if (
      activeBlock &&
      (activeBlock.chapter.id !== chapter.id || activeBlock.section.id !== section.id)
    ) {
      flushBlock();
    }
    if (!activeBlock) {
      activeBlock = {
        text: '',
        start: lineStart + line.indexOf(trimmedLine),
        chapter,
        section,
      };
    }
    activeBlock.text += `${trimmedLine}${lineIndex < lines.length - 1 ? '\n' : ''}`;
  }

  flushBlock();
  return chunks;
}

function normalizeHeading(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function splitSourceParagraph(
  paragraph: string,
  maxLength: number
): { content: string; start: number }[] {
  const segments: { content: string; start: number }[] = [];
  let start = 0;

  while (start < paragraph.length) {
    while (/\s/.test(paragraph[start] || '')) start += 1;
    if (start >= paragraph.length) break;

    let end = Math.min(start + maxLength, paragraph.length);
    if (end < paragraph.length) {
      const whitespace = Math.max(paragraph.lastIndexOf(' ', end), paragraph.lastIndexOf('\n', end));
      if (whitespace > start + maxLength * 0.6) end = whitespace;
    }

    const rawSegment = paragraph.slice(start, end);
    const content = rawSegment.trim();
    if (content.length > 20) {
      segments.push({
        content,
        start: start + rawSegment.indexOf(content),
      });
    }
    start = end;
  }

  return segments;
}

/**
 * Use Gemini API to analyze document structure and identify knowledge units
 */
async function tryAIStructureAnalysis(
  text: string,
  fileName: string
): Promise<{ chapters: DocumentChapter[]; knowledgeUnits: KnowledgeUnit[] } | null> {
  const ai = getGeminiClient();
  if (!ai) return null;

  try {
    const sampleExcerpt = text.slice(0, 12000);
    const prompt = `Phân tích cấu trúc tài liệu học tập sau đây (Tên tài liệu: "${fileName}").
Hãy trích xuất danh sách các Chương (Chapters), các Mục (Sections) và các Đơn vị kiến thức trọng tâm (Knowledge Units).
Đảm bảo tính chính xác và bám sát văn bản tiếng Việt.

Nội dung tài liệu:
"""
${sampleExcerpt}
"""

Trả về JSON tuân thủ cấu trúc sau:
{
  "chapters": [
    {
      "chapterNumber": 1,
      "title": "Chương 1 – ...",
      "pageStart": 1,
      "pageEnd": 10,
      "sections": [
        {
          "sectionNumber": "1.1",
          "title": "...",
          "page": 2,
          "summary": "..."
        }
      ]
    }
  ],
  "knowledgeUnits": [
    {
      "chapter": "Chương 1 – ...",
      "section": "1.1 ...",
      "name": "Tên đơn vị kiến thức (ví dụ: Mô hình OSI, Câu lệnh SELECT, ...)",
      "type": "concept" | "definition" | "principle" | "process" | "formula" | "rule" | "comparison",
      "description": "Mô tả ngắn gọn về đơn vị kiến thức này",
      "importance": "core" | "important" | "supplementary",
      "sourceText": "Đoạn văn bản nguyên gốc nói về kiến thức này",
      "pageNumber": 2
    }
  ]
}`;

    const response = await callGeminiWithRetry({
      step: 'document-structure',
      timeoutMs: 45000,
      maxRetries: 2,
      primaryModel: AI_MODEL,
      fn: (client, model) =>
        client.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
          },
        }),
    });

    if (response.text) {
      const parsed = JSON.parse(response.text);
      if (parsed.chapters && Array.isArray(parsed.chapters) && parsed.chapters.length > 0) {
        // Format with IDs
        const formattedChapters: DocumentChapter[] = parsed.chapters.map(
          (c: any, cIdx: number) => ({
            id: `chap-${c.chapterNumber || cIdx + 1}-${cIdx + 1}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            chapterNumber: c.chapterNumber || cIdx + 1,
            title: c.title || `Chương ${cIdx + 1}`,
            pageStart: c.pageStart || 1,
            pageEnd: c.pageEnd || 10,
            sections: (c.sections || []).map((s: any, sIdx: number) => ({
              id: `sec-${cIdx + 1}_${sIdx + 1}`,
              chapterId: `chap-${c.chapterNumber || cIdx + 1}`,
              sectionNumber: s.sectionNumber || `${cIdx + 1}.${sIdx + 1}`,
              title: s.title || `Mục ${sIdx + 1}`,
              page: s.page || c.pageStart || 1,
              summary: s.summary || '',
            })),
          })
        );

        const formattedKus: KnowledgeUnit[] = (parsed.knowledgeUnits || []).map(
          (ku: any, kIdx: number) => ({
            id: `ku-ai-${kIdx + 1}`,
            documentId: `doc-${Date.now()}`,
            chapter: ku.chapter || (formattedChapters[0]?.title ?? 'Chương 1'),
            section: ku.section || '1.1 Tổng quan',
            name: ku.name || 'Khái niệm',
            type: ku.type || 'concept',
            description: ku.description || '',
            importance: ku.importance || 'core',
            sourceChunkId: `chunk-ai-${kIdx + 1}`,
            sourceText: ku.sourceText || ku.description || '',
            pageNumber: ku.pageNumber || 1,
          })
        );

        return { chapters: formattedChapters, knowledgeUnits: formattedKus };
      }
    }
  } catch (error) {
    console.warn('Gemini structure extraction fallback to rule-based parser:', error);
  }

  return null;
}
