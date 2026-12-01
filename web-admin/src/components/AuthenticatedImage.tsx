import React, { useEffect, useState } from 'react';
import { fetchAuthenticatedMediaUrl } from '../utils/api';

interface AuthenticatedImageProps {
  src?: string | null;
  alt: string;
  className?: string;
  fallback?: React.ReactNode;
}

export const AuthenticatedImage: React.FC<AuthenticatedImageProps> = ({
  src,
  alt,
  className,
  fallback = null,
}) => {
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(() =>
    src && (src.startsWith('data:') || src.startsWith('blob:')) ? src : null
  );

  useEffect(() => {
    if (!src) {
      setResolvedSrc(null);
      return;
    }

    if (src.startsWith('data:') || src.startsWith('blob:')) {
      setResolvedSrc(src);
      return;
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let revokeFn: (() => void) | undefined;
    let isCancelled = false;

    fetchAuthenticatedMediaUrl(src, controller?.signal)
      .then((res) => {
        if (isCancelled) {
          if (res.revoke) res.revoke();
          return;
        }
        revokeFn = res.revoke;
        setResolvedSrc(res.url);
      })
      .catch(() => {
        if (!isCancelled) {
          setResolvedSrc(null);
        }
      });

    return () => {
      isCancelled = true;
      if (controller) controller.abort();
      if (revokeFn) revokeFn();
    };
  }, [src]);

  if (!resolvedSrc) {
    return <>{fallback}</>;
  }

  return <img src={resolvedSrc} alt={alt} className={className} />;
};

export default AuthenticatedImage;
