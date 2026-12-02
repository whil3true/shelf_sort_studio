export const studioWidth = 480;
export const studioHeight = 800;
export const centerX = studioWidth / 2;

// Align the painted faces, excluding soft shadows and the shelf texture's transparent rim.
export const compositionWidth = 432;
export const compositionLeft = centerX - compositionWidth / 2;
export const compositionRight = centerX + compositionWidth / 2;

const navigationWidth = 61;
export const navigation = {
  width: navigationWidth,
  height: 56,
  backX: compositionLeft + navigationWidth / 2,
  settingsX: compositionRight - navigationWidth / 2,
  titleWidth: compositionWidth - 2 * (navigationWidth + 12),
  y: 54,
};

export const campaignLayout = { panelHeight: 276, titleY: 306, primaryY: 390, levelsY: 472 };

export const shelfSize = { width: 216, height: 136 };
const shelfStep = { x: 222, y: 147 };
const compactBoardOffset = 60;
const blockGap = 16;

export const gameSpacing = {
  infoGap: 12,
  instructionGap: 10,
  chapterHeight: 42,
  noticeHeight: 54,
  noticePadding: 8,
  controlsHeight: 59,
  controlsGap: 18,
};

export function columns(count: number, gap: number) {
  const width = (compositionWidth - (count - 1) * gap) / count;
  return { width, center: (index: number) => compositionLeft + width / 2 + index * (width + gap) };
}

const rowCount = (shelves: number) => Math.ceil(shelves / 2);

export function gameHeaderY(shelves: number) {
  return navigation.y + (rowCount(shelves) < 3 ? compactBoardOffset : 0);
}

export function gameBoardTop(shelves: number, instructionBottom = 0) {
  return Math.max(gameHeaderY(shelves) + 168, instructionBottom + blockGap);
}

export function shelfCenter(index: number, shelves: number, top: number) {
  return {
    x: shelves % 2 === 1 && index === shelves - 1 ? centerX : centerX + (index % 2 - 0.5) * shelfStep.x,
    y: top + shelfSize.height / 2 + Math.floor(index / 2) * shelfStep.y,
  };
}

export function gameControlsY(shelves: number, top: number) {
  const boardBottom = top + shelfSize.height + (rowCount(shelves) - 1) * shelfStep.y;
  return boardBottom + gameSpacing.controlsGap + gameSpacing.controlsHeight / 2;
}
