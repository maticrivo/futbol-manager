import { describe, expect, it } from 'vitest'
import { coordsFromMapUrl, isShortMapLink, nearestImsLocation, type ImsLocation } from '@/lib/geo'

// What https://maps.app.goo.gl/WPPALMNQFfW3MX7L6 (Kfar HaNoar Onim) expands to.
const ONIM = 'https://www.google.com/maps/place/%D7%9B%D7%A4%D7%A8+%D7%94%D7%A0%D7%95%D7%A2%D7%A8+%D7%90%D7%95%D7%A0%D7%99%D7%9D%E2%80%AD/@32.18379,34.9047226,17z/data=!4m6!3m5!1s0x151d3852d6b3b427:0xc95776f0c4ddeaf5!8m2!3d32.183408!4d34.9057407!16s%2Fg%2F1yfj4znvy'

const locations: ImsLocation[] = [
  { lid: 16, name: 'Kfar Sava', lat: 32.1726, lon: 34.908 },
  { lid: 24, name: 'Hod HaSharon', lat: 32.1555, lon: 34.8975 },
  { lid: 21, name: "Ra'anana", lat: 32.1807, lon: 34.8709 },
  { lid: 2, name: 'Tel Aviv - Yafo', lat: 32.0667, lon: 34.7667 },
]

describe('coordsFromMapUrl', () => {
  it('prefers the place pin over the map centre', () => {
    expect(coordsFromMapUrl(ONIM)).toEqual({ lat: 32.183408, lon: 34.9057407 })
  })

  it('falls back to the map centre', () => {
    expect(coordsFromMapUrl('https://www.google.com/maps/@32.18379,34.9047226,17z'))
      .toEqual({ lat: 32.18379, lon: 34.9047226 })
  })

  it('reads q= and Waze ll=', () => {
    expect(coordsFromMapUrl('https://maps.google.com/?q=32.1834,34.9057')).toEqual({ lat: 32.1834, lon: 34.9057 })
    expect(coordsFromMapUrl('https://waze.com/ul?ll=32.1834%2C34.9057&navigate=yes')).toEqual({ lat: 32.1834, lon: 34.9057 })
  })

  it('returns null for links without coordinates', () => {
    expect(coordsFromMapUrl('https://maps.app.goo.gl/WPPALMNQFfW3MX7L6')).toBeNull()
    expect(coordsFromMapUrl('https://maps.google.com/?q=Kfar+HaNoar+Onim')).toBeNull()
    expect(coordsFromMapUrl('not a url')).toBeNull()
  })

  it('rejects coordinates out of range', () => {
    expect(coordsFromMapUrl('https://maps.google.com/?q=132.1,34.9')).toBeNull()
  })
})

describe('isShortMapLink', () => {
  it('recognises Google short links only', () => {
    expect(isShortMapLink('https://maps.app.goo.gl/WPPALMNQFfW3MX7L6')).toBe(true)
    expect(isShortMapLink('https://goo.gl/maps/abc')).toBe(true)
    expect(isShortMapLink('https://goo.gl/other')).toBe(false)
    expect(isShortMapLink(ONIM)).toBe(false)
  })
})

describe('nearestImsLocation', () => {
  it('picks Kfar Saba for Onim', () => {
    const nearest = nearestImsLocation({ lat: 32.183408, lon: 34.9057407 }, locations)
    expect(nearest?.location.lid).toBe(16)
    expect(nearest?.km).toBeCloseTo(1.2, 1)
  })

  it('gives up beyond the cut-off', () => {
    expect(nearestImsLocation({ lat: 29.55, lon: 34.95 }, locations)).toBeNull() // Eilat
    expect(nearestImsLocation({ lat: 32.183408, lon: 34.9057407 }, locations, 1)).toBeNull()
  })
})
