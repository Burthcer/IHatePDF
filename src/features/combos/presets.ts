/** Combos: the normal tool screens one after another; each step's result opens in the next one. */
import { Combine, ImagePlus, FileStack, FileType, Scissors, Wand2, type LucideIcon } from 'lucide-react';
import type { ToolType } from '../../types/pdf';

/** 'collect' takes any files and turns them into PDFs (only used by "Mix anything"). */
export type Step = ToolType | 'collect';

export interface Combo {
  id: string;
  title: string;
  body: string;
  icon: LucideIcon;
  /** Empty for "Make your own": the user picks. */
  steps: Step[];
}

export const COMBOS: Combo[] = [
  { id: 'photos', title: 'Photos → small PDF', body: 'Make a PDF from pictures, then compress it.', icon: ImagePlus, steps: ['imageToPdf', 'compress'] },
  { id: 'merge', title: 'Merge + compress', body: 'Join PDFs, then shrink the result.', icon: Combine, steps: ['merge', 'compress'] },
  { id: 'office', title: 'Word → small PDF', body: 'Convert a Word document, then compress it.', icon: FileType, steps: ['wordToPdf', 'compress'] },
  { id: 'mixed', title: 'Mix anything → one PDF', body: 'Photos, PDFs and Office files: arrange, merge, compress.', icon: FileStack, steps: ['collect', 'merge', 'compress'] },
  { id: 'split', title: 'Compress + split', body: 'Shrink a PDF, then cut it into parts.', icon: Scissors, steps: ['compress', 'split'] },
  { id: 'custom', title: 'Make your own', body: 'Pick any two tools that fit together, and keep the pair.', icon: Wand2, steps: [] },
];

export const comboFromHash = (): string | null => COMBOS.find((c) => window.location.hash === `#/combo/${c.id}`)?.id ?? null;

/** Tools whose result is one PDF. */
export const FIRST: ToolType[] = ['imageToPdf', 'scanToPdf', 'wordToPdf', 'excelToPdf', 'pptToPdf', 'htmlToPdf', 'merge', 'organize', 'rotate', 'crop', 'compress', 'watermark', 'pageNumbers', 'sign', 'redact', 'forms', 'editPdf', 'unlock', 'repair'];
/** Tools that take one PDF. */
export const SECOND: ToolType[] = ['compress', 'split', 'organize', 'rotate', 'crop', 'watermark', 'pageNumbers', 'sign', 'redact', 'forms', 'editPdf', 'protect', 'pdfToWord', 'pdfToExcel', 'pdfToPpt', 'pdfToJpg', 'pdfToMarkdown', 'pdfToPdfa'];

/** Pairs that only undo themselves or make no sense. */
const POINTLESS: Partial<Record<ToolType, ToolType[]>> = {
  imageToPdf: ['pdfToJpg'],
  scanToPdf: ['pdfToJpg'],
  wordToPdf: ['pdfToWord'],
  excelToPdf: ['pdfToExcel'],
  pptToPdf: ['pdfToPpt'],
  merge: ['split'],
};
export const allowed = (a: ToolType, b: ToolType) => a !== b && !POINTLESS[a]?.includes(b);
