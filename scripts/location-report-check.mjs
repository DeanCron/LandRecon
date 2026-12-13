import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const base = process.env.LOCATION_TEST_URL || 'http://127.0.0.1:5179'
const browser = await chromium.launch({ headless: true })
const fix = { latitude: 47.610123456, longitude: -122.330123456, accuracy: 18 }
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, geolocation: fix, permissions: ['geolocation'] })
  const requests = []
  const errors = []
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.includes('/search/2/search/')) {
      return route.fulfill({ json: { results: [
        { id: 'street', address: { streetNumber: '350', streetName: '5th Street', municipality: 'New York', postalCode: '11215' } },
        { id: 'avenue', address: { streetNumber: '350', streetName: '5th Avenue', municipality: 'New York', countrySubdivision: 'NY', postalCode: '10118' } },
      ] } })
    }
    if (url.pathname.includes('/reverseGeocode/')) {
      requests.push(url.href)
      return route.fulfill({ json: { addresses: [{ position: '48,-123', address: { countryCode: 'US', freeformAddress: 'Nearby fixture street' } }] } })
    }
    if (url.pathname.includes('/geocode/')) {
      requests.push(url.href)
      return route.fulfill({ json: { results: [{ position: { lat: 40, lon: -75 } }] } })
    }
    if (url.pathname.includes('FAC_Superfund_Site_Boundaries_EPA_Public')) return route.fulfill({ status: 503 })
    if (url.pathname === '/data/data-centers.json') {
      return route.fulfill({ json: [1, 2, 3].map((id) => ({
        name: `Fixture facility ${id}`, lat: fix.latitude, lng: fix.longitude, status: 'Operational',
      })) })
    }
    if (url.origin === base && !/^\/(api|overpass|overpass2|data)\//.test(url.pathname)) return route.continue()
    requests.push(url.href)
    if (url.pathname.endsWith('.pmtiles') || url.pathname.includes('/tile/')) return route.abort()
    return route.fulfill({ json: { elements: [], features: [], results: [] } })
  })
  const page = await context.newPage()
  const artifacts = process.env.LOCATION_TEST_ARTIFACTS
  if (artifacts) await mkdir(artifacts, { recursive: true })
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(base)
  const addressInput = page.getByRole('textbox', { name: 'U.S. address to analyze' })
  await addressInput.fill('350 5th Ave')
  const firstAddress = page.getByRole('option').first()
  await firstAddress.waitFor()
  assert.equal(await firstAddress.locator('strong').innerText(), '350 5th Avenue')
  assert.equal(await firstAddress.locator('.address-suggestion-label > span').innerText(), 'New York, NY 10118')
  await addressInput.fill('')
  const homeLocate = page.getByRole('button', { name: 'Score my location', exact: true })
  const box = await homeLocate.boundingBox()
  assert.ok(box && box.width >= 44 && box.height >= 44, 'Home location action must be at least 44x44')
  await homeLocate.click()
  await page.waitForURL('**/map')
  await page.locator('.analysis-location-context').waitFor({ state: 'visible', timeout: 60000 })
  assert.match(await page.locator('.analysis-location-context').innerText(), /accuracy radius 18 m/)
  for (const key of ['address', 'lat', 'lng', 'accuracy', 'capturedAt', 'locationLabel']) {
    assert.equal(new URL(page.url()).searchParams.has(key), false)
  }
  assert.equal(requests.filter((url) => url.includes('/geocode/')).length, 0, 'GPS must never forward-geocode the label')
  await page.waitForFunction(() => document.querySelector('.analysis-save-btn:enabled'), null, { timeout: 90000 })
  assert.ok(requests.some((url) => {
    const text = decodeURIComponent(url)
    return !text.includes('/reverseGeocode/') && text.includes(String(fix.latitude)) && text.includes(String(fix.longitude))
  }), 'Analysis providers must receive the original GPS coordinates')

  const report = page.locator('.analysis-panel')
  assert.equal(await page.locator('.tour-overlay').count(), 0)
  assert.match(await report.locator('.analysis-score-coverage').innerText(), /checks lack data/)
  assert.match(await report.locator('.analysis-score-drivers').innerText(), /Data Centers/)
  const unavailable = report.getByRole('button', { name: /Superfund data unavailable/ })
  assert.match(await unavailable.locator('..').getAttribute('class'), /\bunavailable\b/)
  const dataCenters = report.getByRole('button', { name: /Data Centers.*Impacts not measured/ })
  assert.match(await dataCenters.locator('..').getAttribute('class'), /\bnearby\b/)
  const noFlags = report.getByRole('button', { name: /checks? with no flags/ })
  const displayedCount = Number((await noFlags.innerText()).match(/\d+/)?.[0])
  await noFlags.click()
  assert.equal(await report.locator('.analysis-card:is(.clear,.good)').count(), displayedCount)
  await noFlags.click()
  const scoreDetails = report.getByRole('button', { name: 'How this score is calculated' })
  await scoreDetails.focus()
  await page.keyboard.press('Enter')
  const breakdown = page.getByRole('dialog', { name: 'Analysis detail' })
  await breakdown.getByText('Score Breakdown', { exact: false }).waitFor()
  const superfundBreakdown = breakdown.locator('.score-breakdown-row').filter({ hasText: 'Superfund Sites' })
  assert.match(await superfundBreakdown.innerText(), /Data unavailable/)
  assert.equal(await superfundBreakdown.locator('.score-breakdown-bar-track').count(), 0)
  assert.equal(await scoreDetails.getAttribute('aria-expanded'), 'true')
  await page.keyboard.press('Escape')
  assert.equal(await scoreDetails.getAttribute('aria-expanded'), 'false')
  await report.getByText('More', { exact: true }).click()
  const tourTrigger = report.getByRole('button', { name: 'Take a quick tour' })
  await tourTrigger.focus()
  await page.keyboard.press('Enter')
  const tour = page.getByRole('dialog', { name: 'LandRecon tour' })
  await tour.getByText('1 / 3').waitFor()
  await page.keyboard.press('Escape')
  await tour.waitFor({ state: 'detached' })
  assert.equal(await tourTrigger.evaluate((el) => el === document.activeElement), true)
  await report.getByText('More', { exact: true }).click()

  for (const [width, height] of [[320, 568], [375, 667], [390, 844], [844, 390], [1280, 800]]) {
    await page.setViewportSize({ width, height })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `No page overflow at ${width}px`)
    for (const selector of ['.map-score-location', '.analysis-action-btn', '.analysis-close', '.analysis-score-disclosure']) {
      for (const action of await page.locator(selector).all()) {
        if (!await action.isVisible()) continue
        const rect = await action.boundingBox()
        assert.ok(rect && rect.width >= 44 && rect.height >= 44, `${selector} must be at least 44x44 at ${width}px`)
      }
    }
    const last = page.locator('.analysis-content').locator('button').last()
    await last.scrollIntoViewIfNeeded()
    assert.ok(await last.isVisible(), `Report's last action reachable at ${width}px`)
    if (artifacts && (width === 390 || width === 1280)) {
      await page.locator('.analysis-panel').evaluate((panel) => { panel.scrollTop = 0 })
      await page.screenshot({ path: join(artifacts, `gps-report-${width}.png`) })
    }
  }

  await page.setViewportSize({ width: 390, height: 844 })
  const save = page.getByRole('button', { name: 'Save for comparison' })
  await save.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.querySelector('.analysis-save-btn:enabled'), null, { timeout: 90000 })
  await save.click()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('lr_saved_analyses'))[0])
  assert.equal(saved.gps.lat, fix.latitude)
  assert.equal(saved.gps.lng, fix.longitude)

  const downloadPromise = page.waitForEvent('download')
  const exportGroup = report.getByText('Export & share', { exact: true })
  await exportGroup.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Download PDF report' }).click()
  const download = await downloadPromise
  assert.match(download.suggestedFilename(), /^LandRecon-.*\.pdf$/)
  const chunks = []
  for await (const chunk of await download.createReadStream()) chunks.push(chunk)
  assert.equal(Buffer.concat(chunks).subarray(0, 5).toString(), '%PDF-')

  await page.getByRole('button', { name: 'Share link', exact: true }).click()
  await page.getByText('This link reveals the analyzed GPS location', { exact: false }).waitFor()
  const shareLink = await page.locator('.share-modal-input').inputValue()
  assert.equal(new URL(shareLink).searchParams.get('lat'), String(fix.latitude))
  await page.goto(shareLink)
  await page.locator('.analysis-location-context').waitFor({ state: 'visible' })
  for (const key of ['address', 'lat', 'lng', 'accuracy', 'capturedAt', 'locationLabel']) {
    assert.equal(new URL(page.url()).searchParams.has(key), false)
  }

  await page.getByRole('button', { name: 'Close analysis' }).click()
  await page.getByRole('button', { name: 'Home', exact: true }).click()
  for (const width of [320, 375, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 })
    for (const selector of ['.home-saved-go', '.home-saved-item .home-recent-remove']) {
      const rect = await page.locator(selector).first().boundingBox()
      assert.ok(rect && rect.width >= 44 && rect.height >= 44, `${selector} must be at least 44x44 at ${width}px`)
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      JSON.stringify(await page.evaluate(() => ({
        width: innerWidth, scroll: document.documentElement.scrollWidth,
        overflow: [...document.querySelectorAll('body *')].filter((el) => el.getBoundingClientRect().right > innerWidth)
          .map((el) => ({ class: el.className, right: el.getBoundingClientRect().right })).slice(0, 12),
      }))))
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.home-saved-go').first().click()
  await page.locator('.analysis-location-context').waitFor({ state: 'visible' })
  assert.equal(await page.evaluate(() => history.state.usr.landReconGps.lat), fix.latitude)

  await page.getByRole('button', { name: 'Close analysis' }).click()
  await context.setGeolocation({ latitude: 47.62, longitude: -122.34, accuracy: 500 })
  await page.getByRole('button', { name: 'Score my location', exact: true }).click()
  await page.locator('.analysis-location-context').filter({ hasText: 'accuracy radius 500 m' }).waitFor()
  assert.equal(await page.evaluate(() => history.state.usr.landReconGps.lat), 47.62)
  await page.getByRole('button', { name: 'Close analysis' }).click()
  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await context.clearPermissions()
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
      getCurrentPosition: (_success, failure) => failure({ code: 1 }),
    } })
  })
  await page.getByRole('button', { name: 'Score my location', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: 'blocked' }).waitFor()
  assert.deepEqual(errors, [], 'No uncaught browser errors')
  console.log('GPS report browser checks passed: exact coordinates, phone layouts, saved replay, PDF download, sharing, rescoring, and denial.')
} finally {
  await browser.close()
}
