import { useState } from 'react';
import type { GameState } from '../types/simulation';
import { LINE_FULL_NAME } from '../utils/lineDisplay';
import { applyTemplate } from '../utils/renderMarkdown';
import DocumentReader, { type DocumentEntry } from '../components/DocumentReader';
import welcomeMemoRaw from '../data/documents/welcomeMemo.md?raw';
import howToPlayRaw from '../data/documents/howToPlay.md?raw';
import investmentMemoRaw from '../data/documents/investmentMemo.md?raw';
import underwritingMemoRaw from '../data/documents/underwritingMemorandum.md?raw';
import { buildInvestmentMemo, currentAllocation } from '../utils/investmentMemo';

// ============================================================================
// THE MEMOS THE INTRODUCTION SHOWS — the one list (pr/intro-memos).
//
// The Introduction is the one place a player opens these memos: this page, in
// GameShell's Introduction tab, for single player, Test player, a hosted team and
// a viewer alike. (The Investments and Departments tabs, which carried the
// Investment memo too, are hidden — game/tabs.tsx HIDDEN_TABS.)
// ⚠ HIDDEN, NOT DELETED: the Investment ('investment') and Underwriting
// ('underwriting') memos are still built below. To bring one back, add its id
// here; the list shows them in the order they are built.
// ============================================================================
const SHOWN_INTRODUCTION_MEMOS: readonly string[] = ['welcome', 'howToPlay'];

interface IntroductionPageProps {
  gameState: GameState;
}

// "A", "A and B", or "A, B and C" — the memo's natural list, no serial comma.
function naturalList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// ============================================================================
// THE WELCOME MEMORANDUM'S FIGURES — every one READ FROM THE GAME, never typed.
//
// ⚠ IT DESCRIBES THE POOL AS THE TEAM TAKES IT OVER: the policy year it enters is
// the game's first, and "the prior year" is the year before it — the last
// pre-game year, priorHistory's final entry, frozen once written. So the memo
// reads the same in year 9 as in year 1.
//
// ⚠ AND IT CARRIES NO ENGINE DETAIL (see the rule at the head of
// welcomeMemo.md): no funding level, cushion, market share or membership.
// ============================================================================
function buildWelcomeMemoValues(gameState: GameState): Record<string, string> {
  const { setup, priorHistory } = gameState;
  const closedLastYear = priorHistory[priorHistory.length - 1];
  return {
    year: String(setup.startingYear),
    lines: naturalList(setup.activeLines.map(l => LINE_FULL_NAME[l])),
    // "approximately $62.7 million": the memo writes "million" itself.
    surplus: `${closedLastYear.endingSurplus < 0 ? '−' : ''}$${Math.abs(closedLastYear.endingSurplus / 1e6).toFixed(1)}`,
  };
}

// ============================================================================
// HOW TO PLAY'S YEARS — READ FROM THE GAME, as the Welcome memo's year is: the
// game's length and its first and last years. A five-year game from 2027 reads
// "a five-year simulation… from 2027 through 2031… at the end of Year 5".
// ============================================================================
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

function buildHowToPlayValues(gameState: GameState): Record<string, string> {
  const { gameLength, startingYear } = gameState.setup;
  return {
    lengthWord: NUMBER_WORDS[gameLength] ?? String(gameLength),
    firstYear: String(startingYear),
    lastYear: String(startingYear + gameLength - 1),
    length: String(gameLength),
  };
}

export default function IntroductionPage({ gameState }: IntroductionPageProps) {
  const [selectedId, setSelectedId] = useState('welcome');

  const allDocuments: DocumentEntry[] = [
    {
      id: 'welcome',
      title: 'Welcome Memorandum',
      summary: `From the Board of Directors, Program Year ${gameState.setup.startingYear}`,
      content: applyTemplate(welcomeMemoRaw, buildWelcomeMemoValues(gameState)),
    },
    {
      id: 'howToPlay',
      title: 'How to Play',
      summary: 'The yearly cycle, your decisions, and the reports',
      content: applyTemplate(howToPlayRaw, buildHowToPlayValues(gameState)),
    },
    {
      // Its figures are the game's: the asset classes' parameters and the
      // Pool's allocation in force (buildInvestmentMemo, currentAllocation).
      id: 'investment',
      title: 'Investment Memorandum',
      summary: 'From the Finance Department',
      content: buildInvestmentMemo(investmentMemoRaw, currentAllocation(gameState)),
    },
    {
      id: 'underwriting',
      title: 'Underwriting Memorandum',
      summary: 'From the Underwriting Department',
      content: underwritingMemoRaw,
    },
  ];
  const documents = allDocuments.filter(d => SHOWN_INTRODUCTION_MEMOS.includes(d.id));

  return <DocumentReader documents={documents} selectedId={selectedId} onSelect={setSelectedId} />;
}
