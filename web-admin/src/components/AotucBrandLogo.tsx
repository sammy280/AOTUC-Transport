import React from 'react';
import { AOTUC_BRANDING } from '../config/branding';
import DualBranding from './DualBranding';

interface AotucBrandLogoProps {
  variant?: 'seal' | 'banner' | 'header' | 'compact' | 'dual';
  size?: 'sm' | 'md' | 'lg' | 'xl';
  showMotto?: boolean;
  className?: string;
}

export const AotucBrandLogo: React.FC<AotucBrandLogoProps> = ({
  variant = 'seal',
  size = 'md',
  showMotto = false,
  className = '',
}) => {
  const sealSizesPx = {
    sm: 28,
    md: 36,
    lg: 48,
    xl: 64,
  };

  if (variant === 'banner') {
    return (
      <div className={`rounded-xl overflow-hidden shadow-lg border border-slate-700/50 bg-[#0B1E36] ${className}`}>
        <img
          src={AOTUC_BRANDING.assets.banner}
          alt={`${AOTUC_BRANDING.fullName} — ${AOTUC_BRANDING.motto}`}
          className="w-full h-auto object-cover select-none"
        />
      </div>
    );
  }

  if (variant === 'header' || variant === 'dual') {
    return <DualBranding variant="page-header" showMotto={showMotto} className={className} />;
  }

  if (variant === 'compact') {
    return <DualBranding variant="compact" showMotto={showMotto} className={className} />;
  }

  const px = sealSizesPx[size];
  return (
    <img
      src={AOTUC_BRANDING.assets.seal}
      alt={AOTUC_BRANDING.fullName}
      style={{
        width: `${px}px`,
        height: `${px}px`,
        maxWidth: `${px}px`,
        maxHeight: `${px}px`,
        objectFit: 'contain',
      }}
      className={`rounded-full shadow-sm bg-white border border-slate-200 dark:border-slate-700 select-none ${className}`}
    />
  );
};

export default AotucBrandLogo;
