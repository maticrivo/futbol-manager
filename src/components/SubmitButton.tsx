'use client'

import { useFormStatus } from 'react-dom'

const sizes = {
  sm: 'h-9 px-3 text-xs rounded-[var(--radius-sm)]',
  md: 'px-4 py-2 rounded-md',
}

export default function SubmitButton({
  label, pendingLabel, primary = false, size = 'md',
}: { label: string; pendingLabel: string; primary?: boolean; size?: 'sm' | 'md' }) {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className={`cursor-pointer border font-medium disabled:cursor-wait disabled:opacity-60 ${sizes[size]} ${
        primary ? 'border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800' : 'hover:bg-current/5'
      }`}
    >
      {pending ? pendingLabel : label}
    </button>
  )
}
