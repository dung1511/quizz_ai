import React, { useCallback, useEffect, useState } from 'react';
import TikzJax from 'react-tikzjax';
import { sanitizeTikzCode } from '../utils/tikzValidation';

interface TikzFigureProps {
  tikzCode: string;
  onError?: (error: Error) => void;
}

export const TikzFigure: React.FC<TikzFigureProps> = ({ tikzCode, onError }) => {
  const safeCode = sanitizeTikzCode(tikzCode);
  const [renderError, setRenderError] = useState<string>();
  const reportError = useCallback(
    (error: Error) => {
      setRenderError(error.message);
      onError?.(error);
    },
    [onError]
  );

  useEffect(() => {
    setRenderError(undefined);
  }, [tikzCode]);

  useEffect(() => {
    if (!safeCode) {
      reportError(new Error('Mã TikZ không hợp lệ hoặc có lệnh không được hỗ trợ.'));
    }
  }, [reportError, safeCode]);

  if (!safeCode) {
    return (
      <div className="my-4 flex justify-center" role="alert">
        <p className="text-xs text-red-700">Mã TikZ không hợp lệ; không thể hiển thị hình.</p>
      </div>
    );
  }

  if (renderError) {
    return (
      <div className="my-4 flex justify-center" role="alert">
        <p className="text-xs text-amber-800">{renderError}</p>
      </div>
    );
  }

  const source = tikzCode.trim();
  const hasFullEnvironment =
    /^\s*\\begin\{tikzpicture\}\s*[\s\S]*\\end\{tikzpicture\}\s*$/.test(source);
  const hasEnvironmentOptions = /^\s*\\begin\{tikzpicture\}\s*\[/.test(source);
  const content =
    hasFullEnvironment && !hasEnvironmentOptions
      ? source
      : `\\begin{tikzpicture}\n${safeCode}\n\\end{tikzpicture}`;

  return (
    <div className="my-4 flex justify-center">
      <TikzJax content={content} onError={reportError} />
    </div>
  );
};
