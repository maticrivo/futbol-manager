import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import SubmitButton from '@/components/SubmitButton'

it('renders the small size at 36px like Button size="sm"', () => {
  const html = renderToStaticMarkup(
    <form><SubmitButton label="Save" pendingLabel="Saving" size="sm" /></form>,
  )
  expect(html).toContain('h-9')
})

it('defaults to the medium size classes', () => {
  const html = renderToStaticMarkup(
    <form><SubmitButton label="Save" pendingLabel="Saving" /></form>,
  )
  expect(html).toContain('px-4 py-2')
  expect(html).not.toContain('h-9')
})
