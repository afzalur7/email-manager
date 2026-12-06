import { Server } from 'lucide-react';

/** Small marks for the three kinds of inbox. */
export function ProviderIcon({ provider, className = 'h-4 w-4' }) {
    if (provider === 'gmail') {
        return (
            <svg viewBox="0 0 24 24" className={className} fill="#ea4335" aria-hidden="true">
                <path d="M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z" />
            </svg>
        );
    }
    if (provider === 'outlook') {
        return (
            <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
                <path d="M14.5 7.5h6A1.5 1.5 0 0 1 22 9v7a1.5 1.5 0 0 1-1.5 1.5h-6z" fill="#28a8ea" />
                <rect x="1.5" y="4.5" width="13" height="15" rx="2.2" fill="#0f6cbd" />
                <ellipse cx="8" cy="12" rx="2.9" ry="3.5" fill="none" stroke="#fff" strokeWidth="1.8" />
            </svg>
        );
    }
    return <Server className={`${className} text-slate-500`} aria-hidden="true" />;
}

const PERSONAL = {
    gmail: ['gmail.com', 'googlemail.com'],
    outlook: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
};

/** "Gmail" or "Google Workspace", "Outlook" or "Microsoft 365", depending on the address. */
export function providerLabel(sender) {
    if (!sender) return '';
    if (sender.provider === 'smtp') return sender.smtp?.host?.includes('gmail') ? 'Gmail (SMTP)' : sender.smtp?.host?.includes('office365') ? 'Microsoft 365 (SMTP)' : 'SMTP';
    const domain = String(sender.email || '').split('@')[1]?.toLowerCase();
    if (sender.provider === 'gmail') return PERSONAL.gmail.includes(domain) ? 'Gmail' : 'Google Workspace';
    if (sender.provider === 'outlook') return PERSONAL.outlook.includes(domain) ? 'Outlook' : 'Microsoft 365';
    return sender.provider;
}
