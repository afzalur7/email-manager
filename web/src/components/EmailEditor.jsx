import { useEffect, useImperativeHandle, useRef } from 'react';
import Quill from 'quill';
import 'quill/dist/quill.snow.css';

/**
 * The rich-text editor. Its formatting is turned into inline styles before sending
 * (see quillInline.js), so the message looks the same in every mail program.
 */
export default function EmailEditor({ value, onChange, placeholder = 'Write your message…', editorRef }) {
    const holder = useRef(null);
    const quill = useRef(null);
    /** The last HTML this editor itself produced, so our own output is not fed back in. */
    const emitted = useRef(null);

    useEffect(() => {
        // Kept in a local variable: by the time this effect is cleaned up, on
        // unmount, React has already emptied `holder.current`.
        const container = holder.current;
        const editor = new Quill(container, {
            theme: 'snow',
            placeholder,
            modules: {
                toolbar: [
                    [{ header: [1, 2, 3, false] }],
                    ['bold', 'italic', 'underline', { color: [] }, { list: 'ordered' }, { list: 'bullet' }, { align: [] }, 'link', 'clean'],
                ],
            },
        });
        quill.current = editor;
        editor.on('text-change', () => {
            emitted.current = editor.getSemanticHTML();
            onChange(emitted.current);
        });
        if (value) editor.setContents(editor.clipboard.convert({ html: value }), 'silent');

        return () => {
            editor.off('text-change');
            container.innerHTML = '';
            quill.current = null;
        };
        // The editor is created once; later values arrive through the effect below.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // A template was chosen or the content was replaced from outside.
    useEffect(() => {
        const editor = quill.current;
        if (!editor || value === emitted.current) return;
        editor.setContents(editor.clipboard.convert({ html: value || '' }), 'silent');
        emitted.current = editor.getSemanticHTML();
    }, [value]);

    useImperativeHandle(editorRef, () => ({
        /** Put text where the cursor is, or at the end. */
        insert(text) {
            const editor = quill.current;
            if (!editor) return;
            const range = editor.getSelection(true);
            const index = range ? range.index : editor.getLength() - 1;
            editor.insertText(index, text, 'user');
            editor.setSelection(index + text.length, 0);
        },
        focus() {
            quill.current?.focus();
        },
    }));

    return (
        <div className="email-editor">
            <div ref={holder} />
        </div>
    );
}
