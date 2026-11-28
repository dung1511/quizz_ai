import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeParsedRequest } from './requestParser';

test('normalized requests keep web research disabled even when AI enables it', () => {
  const request = normalizeParsedRequest(
    {
      topic: 'Sinh học',
      questionCount: 1,
      difficulty: { easy: 1, medium: 0, hard: 0 },
      knowledgeAreas: ['Quang hợp'],
      needsWebResearch: true,
    },
    { rawPrompt: 'Sinh học' }
  );

  assert.equal(request.needsWebResearch, false);
});
