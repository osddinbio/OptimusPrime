import type { Settings } from 'sigma/settings';
import type { NodeDisplayData, PartialButFor } from 'sigma/types';
import type { EdgeAttributes, NodeAttributes } from '@/lib/interface';
import { drawRoundRect } from '../utils';

const TEXT_COLOR = '#000000';
const MAX_HOVER_TEXT_WIDTH = 280;
const MAX_DESCRIPTION_LENGTH = 140;
const MAX_DESCRIPTION_LINES = 3;

function wrapText(context: CanvasRenderingContext2D, text: string, maxWidth: number) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';

  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && context.measureText(candidate).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }

  if (line) lines.push(line);
  return lines.length > 0 ? lines : [''];
}

function limitDescriptionLines(lines: string[]) {
  if (lines.length <= MAX_DESCRIPTION_LINES) return lines;

  return [...lines.slice(0, MAX_DESCRIPTION_LINES - 1), `${lines[MAX_DESCRIPTION_LINES - 1]}…`];
}

function truncateDescription(description: string) {
  return description.length > MAX_DESCRIPTION_LENGTH ? `${description.slice(0, MAX_DESCRIPTION_LENGTH).trimEnd()}…` : description;
}

/**
 * Custom hover renderer
 * @param context - The canvas 2D context in which the hover will be drawn.
 * @param data - The node data to be displayed in the hover.
 * @param settings - The settings for the hover.
 */
export function drawHover(
  context: CanvasRenderingContext2D,
  data: PartialButFor<NodeDisplayData, 'x' | 'y' | 'size' | 'label' | 'color'>,
  settings: Settings<NodeAttributes, EdgeAttributes>,
  // sizePropertyText?: string,
  // colorPropertyText?: string,
): void {
  const size = 14;
  const font = settings.labelFont;
  const weight = settings.labelWeight;
  const subLabelSize = size - 2;
  const originalLabel = (data as typeof data & { originalLabel?: unknown }).originalLabel;
  const nodeName = `Name: ${typeof originalLabel === 'string' ? originalLabel : data.label || ''}`;
  const nodeId = `ID: ${data.ID ?? ''}`;
  const description = data.description ? `Description: ${truncateDescription(data.description)}` : '';

  // Then we draw the label background
  context.beginPath();
  context.fillStyle = '#fff';
  context.shadowOffsetX = 0;
  context.shadowOffsetY = 2;
  context.shadowBlur = 8;
  context.shadowColor = '#000';

  context.font = `${weight} ${size}px ${font}`;
  const nodeNameLines = wrapText(context, nodeName, MAX_HOVER_TEXT_WIDTH);
  const nodeNameWidth = Math.max(...nodeNameLines.map(line => context.measureText(line).width));
  context.font = `${weight} ${subLabelSize}px ${font}`;
  const nodeIdLines = wrapText(context, nodeId, MAX_HOVER_TEXT_WIDTH);
  const descriptionLines = description ? limitDescriptionLines(wrapText(context, description, MAX_HOVER_TEXT_WIDTH)) : [];
  const nodeIdWidth = nodeId ? Math.max(...nodeIdLines.map(line => context.measureText(line).width)) : 0;
  const descriptionWidth = descriptionLines.length > 0 ? Math.max(...descriptionLines.map(line => context.measureText(line).width)) : 0;
  const textWidth = Math.max(nodeNameWidth, nodeIdWidth, descriptionWidth);

  const x = Math.round(data.x);
  const y = Math.round(data.y);
  const w = Math.round(textWidth + size / 2 + data.size + 3);
  const lineHeight = size + 4;
  const subLineHeight = subLabelSize + 4;
  const hNodename = nodeNameLines.length * lineHeight;
  const hNodeId = nodeId ? nodeIdLines.length * subLineHeight : 0;
  const hDescription = descriptionLines.length * subLineHeight;

  const contentHeight = hNodeId + hNodename + hDescription;
  const contentTop = y - contentHeight / 2;
  const padding = 8;
  drawRoundRect(context, x, contentTop - padding, w, contentHeight + padding * 2, 5);
  context.closePath();
  context.fill();

  context.shadowOffsetX = 0;
  context.shadowOffsetY = 0;
  context.shadowBlur = 0;

  // And finally we draw the labels
  context.fillStyle = data.color;
  context.font = `${weight} ${size}px ${font}`;
  const textX = data.x + data.size + 3;
  const nodeNameTop = contentTop + hNodeId;
  nodeNameLines.forEach((line, index) => {
    context.fillText(line, textX, nodeNameTop + size + index * lineHeight);
  });

  context.fillStyle = TEXT_COLOR;
  context.font = `${weight} ${subLabelSize}px ${font}`;
  const nodeIdTop = contentTop;
  nodeIdLines.forEach((line, index) => {
    context.fillText(line, textX, nodeIdTop + subLabelSize + index * subLineHeight);
  });

  const descriptionTop = nodeNameTop + hNodename;
  descriptionLines.forEach((line, index) => {
    context.fillText(line, textX, descriptionTop + subLabelSize + index * subLineHeight);
  });
}
