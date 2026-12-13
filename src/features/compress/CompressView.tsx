import React, { useState } from 'react';
import type { PDFFile } from '../../types/pdf';
import { AnyCompressView } from './AnyCompressView';
import { PdfCompressView } from './PdfCompressView';

/** One PDF with a preview and a custom size; or any files, several at once. */
export const CompressView: React.FC<{ initialFiles?: PDFFile[]; onBack: () => void }> = (props) => {
  const [any, setAny] = useState(false);
  return any ? <AnyCompressView onBack={() => setAny(false)} /> : <PdfCompressView {...props} onAnyFiles={() => setAny(true)} />;
};
