'use client';
export const Print = ({ children = 'Print' }: { children?: string }) => <button type="button" className="btn" onClick={() => window.print()}>{children}</button>;
