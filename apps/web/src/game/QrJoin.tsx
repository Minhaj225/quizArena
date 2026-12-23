import { QRCodeSVG } from 'qrcode.react';

/** Opens the game on a phone, with the code already filled in. */
export function QrJoin({ code, className }: { code: string; className?: string }) {
  const url = `${window.location.origin}/play/${code}`;
  return (
    <QRCodeSVG
      value={url}
      title={`QR code for ${url}`}
      role="img"
      marginSize={3}
      className={className}
    />
  );
}
