import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const base = process.env.LOCATION_TEST_URL || 'http://127.0.0.1:5179'
const browser = await chromium.launch({ headless: true })
const fix = { latitude: 47.610123456, longitude: -122.330123456, accuracy: 18 }
const avenue = {
  id: 'avenue', type: 'Point Address',
  address: { streetNumber: '350', streetName: '5th Avenue', municipality: 'New York', countrySubdivision: 'NY', postalCode: '10118' },
  position: { lat: 40.7484, lon: -73.9857 },
}
const street = {
  ...avenue, id: 'street',
  address: { ...avenue.address, streetName: '5th Street', municipality: 'Brooklyn', postalCode: '11215' },
  position: { lat: 40.672, lon: -73.9842 },
}
// PMTiles v3 header followed by an empty, uncompressed root directory.
const emptyNoiseArchive = Buffer.alloc(128)
emptyNoiseArchive.write('PMTiles')
emptyNoiseArchive[7] = 3
emptyNoiseArchive.writeBigUInt64LE(127n, 8)
emptyNoiseArchive.writeBigUInt64LE(1n, 16)
emptyNoiseArchive[97] = 1
const checkTouchTarget = async (control, description) => {
  const box = await control.boundingBox()
  assert.ok(box && box.width >= 44 && box.height >= 44, `${description} must be at least 44x44`)
}
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, geolocation: fix, permissions: ['geolocation'] })
  await context.addInitScript(() => localStorage.setItem('LR_DEBUG', '1'))
  const requests = []
  const errors = []
  let superfundAvailable = false
  let superfundRequests = 0
  let noiseUnavailable = false
  let costcoAvailable = false
  let costcoRequests = 0
  const initialCostcoResponse = Promise.withResolvers()
  let costcoResponseGate = initialCostcoResponse.promise
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.includes('/search/2/search/')) {
      return route.fulfill({ json: { results: [street, avenue] } })
    }
    if (url.pathname.includes('/reverseGeocode/')) {
      requests.push(url.href)
      return route.fulfill({ json: { addresses: [{ position: '48,-123', address: { countryCode: 'US', freeformAddress: 'Nearby fixture street' } }] } })
    }
    if (url.pathname.includes('/geocode/')) {
      requests.push(url.href)
      return route.fulfill({ json: { results: [street] } })
    }
    if (url.pathname.includes('FAC_Superfund_Site_Boundaries_EPA_Public')) {
      superfundRequests++
      return superfundAvailable ? route.fulfill({ json: { features: [] } }) : route.fulfill({ status: 503 })
    }
    if (url.pathname.endsWith('/airport-noise.pmtiles')) {
      return noiseUnavailable ? route.abort() : route.fulfill({ body: emptyNoiseArchive, contentType: 'application/octet-stream' })
    }
    if (url.hostname === 'places.googleapis.com' && route.request().postData()?.includes('Costco Wholesale')) {
      costcoRequests++
      if (costcoResponseGate) await costcoResponseGate
      return costcoAvailable ? route.fulfill({ json: { places: [] } }) : route.fulfill({ status: 503 })
    }
    if (url.pathname === '/maps/api/staticmap') return route.fulfill({ status: 503 })
    if (url.pathname === '/data/data-centers.json') {
      return route.fulfill({ json: [1, 2, 3].map((id) => ({
        name: `Fixture facility ${id}`, lat: fix.latitude + (id === 3 ? 0.02 : 0), lng: fix.longitude, status: 'Operational',
      })) })
    }
    if (url.origin === base && !/^\/(api|overpass|overpass2|data)\//.test(url.pathname)) return route.continue()
    requests.push(url.href)
    if (url.pathname.endsWith('.pmtiles') || url.pathname.includes('/tile/')) return route.abort()
    return route.fulfill({ json: { elements: [], features: [], results: [] } })
  })
  const page = await context.newPage()
  const zooms = []
  page.on('console', (message) => {
    const match = message.text().match(/^\[LR:map\] (?:Initial zoom level|Zoom level): (\d+)$/)
    if (match) zooms.push(Number(match[1]))
  })
  const artifacts = process.env.LOCATION_TEST_ARTIFACTS
  if (artifacts) await mkdir(artifacts, { recursive: true })
  page.on('pageerror', (error) => errors.push(error.stack ?? error.message))
  await page.goto(base)
  const home = page.getByRole('main')
  const addressInput = home.getByRole('combobox', { name: 'U.S. address to analyze' })
  await home.getByRole('heading', { level: 1, name: 'Land Recon' }).waitFor()
  await home.getByRole('button', { name: 'Run neighborhood report' }).waitFor()
  const homeAbout = page.getByRole('button', { name: 'What is LandRecon?' })
  await checkTouchTarget(homeAbout, 'Home About action')
  await checkTouchTarget(page.getByRole('button', { name: 'Privacy' }), 'Home Privacy action')
  await homeAbout.click()
  const about = page.getByRole('dialog', { name: 'About LandRecon' })
  const superfundCopy = (dialog) => dialog.getByRole('listitem').filter({ hasText: 'Superfund Sites' }).innerText()
  const homeSuperfundCopy = await superfundCopy(about)
  await checkTouchTarget(about.getByRole('button', { name: 'Close About' }), 'Home About close')
  await page.keyboard.press('Escape')
  await addressInput.fill('350 5th Ave')
  const firstAddress = page.getByRole('option').first()
  await firstAddress.waitFor()
  assert.equal(await firstAddress.locator('strong').innerText(), '350 5th Avenue')
  assert.equal(await firstAddress.locator('.address-suggestion-label > span').innerText(), 'New York, NY 10118')
  await addressInput.press('ArrowDown')
  assert.equal(await addressInput.getAttribute('aria-activedescendant'), await firstAddress.getAttribute('id'))
  await addressInput.fill('')
  const homeLocate = page.getByRole('button', { name: 'Score my location', exact: true })
  await checkTouchTarget(homeLocate, 'Home location action')
  await homeLocate.click()
  await page.waitForURL('**/map')
  const report = page.locator('.analysis-panel')
  const location = report.locator('.analysis-location-context')
  const progress = report.locator('.analysis-report-progress')
  const score = report.locator('.analysis-score-bar')
  const dataCenters = report.getByRole('button', { name: /Data Centers.*Impacts not measured/ })
  await location.waitFor({ state: 'visible', timeout: 60000 })
  assert.match(await location.innerText(), /accuracy radius 18 m/)
  for (const key of ['address', 'lat', 'lng', 'accuracy', 'capturedAt', 'locationLabel']) {
    assert.equal(new URL(page.url()).searchParams.has(key), false)
  }
  assert.equal(requests.filter((url) => url.includes('/geocode/')).length, 0, 'GPS must never forward-geocode the label')
  await dataCenters.waitFor()
  assert.match(await progress.innerText(), /Checking nearby data/)
  assert.equal(await score.count(), 0, 'Completed findings are visible without an in-progress grade')
  initialCostcoResponse.resolve()
  await page.waitForFunction(() => document.querySelector('.analysis-save-btn:enabled'), null, { timeout: 90000 })
  assert.equal(zooms[0], 15, 'A mobile report starts at neighborhood zoom')
  assert.equal(zooms.at(-1), 15, 'A distant finding does not zoom the mobile map away from the property')
  await report.getByRole('button', { name: 'View map' }).click()
  const layersTrigger = page.getByRole('button', { name: 'Layers', exact: true })
  await checkTouchTarget(layersTrigger, 'Layers button')
  await layersTrigger.press('Enter')
  const layersSheet = page.getByRole('dialog', { name: 'Map layers' })
  await layersSheet.getByText('Water & flooding', { exact: false }).click()
  await layersSheet.getByRole('checkbox', { name: 'FEMA Flood Zones' }).waitFor()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.activeElement?.matches('.layer-toggle-btn'))
  assert.ok(await page.locator('.location-pin').evaluate((pin) => {
    const marker = pin.getBoundingClientRect()
    const map = pin.closest('.map-container').getBoundingClientRect()
    return Math.abs((marker.left + marker.width / 2) - (map.left + map.width / 2)) < 2 &&
      Math.abs((marker.top + marker.height / 2) - (map.top + map.height / 2)) < 2
  }), 'The property stays centered when the mobile report closes')
  await Promise.all([
    page.waitForEvent('console', { predicate: (message) => message.text() === '[LR:map] Zoom level: 16' }),
    page.locator('.map-container').dblclick({ position: { x: 80, y: 180 } }),
  ])
  assert.equal(zooms.at(-1), 16, 'The map remains manually zoomable')
  await page.getByRole('button', { name: 'Open report' }).click()
  assert.ok(requests.some((url) => {
    const text = decodeURIComponent(url)
    return !text.includes('/reverseGeocode/') && text.includes(String(fix.latitude)) && text.includes(String(fix.longitude))
  }), 'Analysis providers must receive the original GPS coordinates')

  assert.equal(await page.locator('.tour-overlay').count(), 0)
  assert.match(await score.innerText(), /Not a safety rating/)
  assert.match(await score.innerText(), /Some data is missing/)
  assert.match(await progress.innerText(), /All 12 checks finished/)
  assert.equal(await progress.evaluate((el) => el.getBoundingClientRect().height), 1, 'Completed progress does not take up report space')
  assert.equal(await report.getByRole('heading', { name: 'What we found' }).count(), 1)
  const missingChecks = report.getByRole('button', { name: /^Checks without data/ })
  const unavailable = report.getByRole('button', { name: /Superfund data unavailable/ })
  assert.equal(await missingChecks.getAttribute('aria-expanded'), 'false')
  assert.equal(await unavailable.count(), 0, 'Missing checks start collapsed')
  await checkTouchTarget(missingChecks, 'Missing checks disclosure')
  await page.emulateMedia({ media: 'print' })
  await unavailable.waitFor({ state: 'visible' })
  assert.equal(await missingChecks.count(), 0, 'Print shows the missing results, not their disclosure control')
  await page.emulateMedia({ media: 'screen' })
  await missingChecks.press('Enter')
  assert.equal(await missingChecks.getAttribute('aria-expanded'), 'true')
  assert.match(await unavailable.locator('..').getAttribute('class'), /\bunavailable\b/)
  assert.equal(await report.locator('.analysis-unavailable-checks').getByText('No tornado data for this location').count(), 1,
    'No data for this location is not a clear result')
  const recovery = report.locator('.analysis-error-banner')
  const retryAll = recovery.getByRole('button', { name: 'Run all checks again', exact: true })
  await retryAll.waitFor()
  assert.match(await retryAll.getAttribute('aria-describedby'), /report-recovery-description/)
  assert.match(await recovery.getByRole('alert').innerText(), /clears the current results/)
  assert.match(await dataCenters.locator('..').getAttribute('class'), /\bnearby\b/)
  assert.ok(await report.evaluate((panel) => {
    const sections = ['.analysis-location-context', '.analysis-report-progress', '.analysis-score-bar', '.analysis-content', '.analysis-report-tools']
      .map((selector) => panel.querySelector(selector))
    return sections.slice(1).every((el, i) =>
      sections[i].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
  }), 'The location and progress precede the score, then findings and tools')
  const noFlags = report.getByRole('button', { name: /^No flags/ })
  const displayedCount = Number((await noFlags.innerText()).match(/\d+/)?.[0])
  await noFlags.click()
  assert.equal(await report.locator('.analysis-card:is(.clear,.good)').count(), displayedCount)
  await noFlags.click()
  const scoreDetails = report.getByRole('button', { name: 'Why this score?' })
  await scoreDetails.focus()
  await page.keyboard.press('Enter')
  const breakdown = page.getByRole('dialog', { name: 'Analysis detail' })
  await breakdown.getByText('Score Breakdown', { exact: false }).waitFor()
  await page.waitForFunction(() => document.activeElement?.matches('.analysis-popout [data-dialog-focus]'))
  const superfundBreakdown = breakdown.locator('.score-breakdown-row').filter({ hasText: 'Superfund Sites' })
  assert.match(await breakdown.locator('p').filter({ hasText: 'What lowered the score most' }).innerText(), /Data Centers/)
  assert.match(await superfundBreakdown.innerText(), /Data unavailable/)
  assert.equal(await superfundBreakdown.locator('.score-breakdown-bar-track').count(), 0)
  assert.equal(await scoreDetails.getAttribute('aria-expanded'), 'true')
  await page.keyboard.press('Escape')
  assert.equal(await scoreDetails.getAttribute('aria-expanded'), 'false')
  assert.equal(await scoreDetails.evaluate((el) => el === document.activeElement), true)
  const costcoRetry = report.getByRole('button', { name: 'Retry Costco search' })
  const costcoDisclosure = report.getByRole('button', { name: /Nearest Costco.*Search failed/ })
  assert.equal(await costcoRetry.evaluate((el) => el.parentElement.closest('button, [role="button"]')), null)
  const costcoRequestsBeforeRetry = costcoRequests
  const costcoResponse = Promise.withResolvers()
  costcoResponseGate = costcoResponse.promise
  await costcoRetry.press('Enter')
  await progress.filter({ hasText: 'Searching for nearby Costcos' }).waitFor()
  assert.equal(await costcoRetry.count(), 0, 'The old retry button is removed while the lookup runs')
  assert.equal(await score.count(), 0, 'A score-affecting retry shows progress instead of a grade')
  assert.equal(await progress.evaluate((el) => el === document.activeElement), true, 'Focus moves to the pending lookup status')
  costcoResponse.resolve()
  await costcoRetry.waitFor()
  await score.waitFor()
  assert.ok(costcoRequests > costcoRequestsBeforeRetry, 'The inline retry should run the Costco lookup')
  assert.equal(await progress.evaluate((el) => el === document.activeElement), true, 'Focus stays on the report when the retry fails')
  await page.keyboard.press('Tab')
  assert.equal(await report.evaluate((el) => el.contains(document.activeElement)), true, 'Tab continues through the report after retrying')
  assert.equal(await breakdown.count(), 0, 'Retrying from the card should not open its details')
  assert.equal(await report.getByRole('button', { name: /Commute Time/ }).count(), 0, 'Commute setup does not occupy a findings card')
  const moreGroup = report.getByRole('button', { name: 'More', exact: true })
  await moreGroup.click()
  const commuteAction = report.getByRole('button', { name: 'Check commute' })
  await commuteAction.press('Enter')
  await breakdown.getByText(/Enter your work address/).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await commuteAction.evaluate((el) => el === document.activeElement), true)
  await report.getByRole('button', { name: 'About LandRecon' }).click()
  assert.equal(await superfundCopy(about), homeSuperfundCopy, 'Home and report About must describe the same Superfund coverage')
  await checkTouchTarget(about.getByRole('button', { name: 'Close About' }), 'Report About close')
  await page.keyboard.press('Escape')
  const tourTrigger = report.getByRole('button', { name: 'Take a quick tour' })
  await tourTrigger.focus()
  await page.keyboard.press('Enter')
  const tour = page.getByRole('dialog', { name: 'LandRecon tour' })
  await tour.getByText('1 / 3').waitFor()
  await page.keyboard.press('Escape')
  await tour.waitFor({ state: 'detached' })
  assert.equal(await tourTrigger.evaluate((el) => el === document.activeElement), true)
  const exportGroup = report.getByRole('button', { name: 'Export & share', exact: true })
  await exportGroup.press('Enter')
  assert.equal(await tourTrigger.isVisible(), false, 'Opening Export & share closes More')
  await moreGroup.press('Enter')
  assert.equal(await report.getByRole('button', { name: 'Share link', exact: true }).isVisible(), false, 'Opening More closes Export & share')
  await moreGroup.press('Enter')

  const toolbar = report.locator('.analysis-report-actions')
  for (const [width, height] of [[320, 568], [375, 667], [390, 844], [844, 390], [1280, 800]]) {
    await page.setViewportSize({ width, height })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `No page overflow at ${width}px`)
    if (width === 320 || width === 390 || width === 1280) {
      assert.ok(await score.locator('.analysis-grade').evaluate((el) => {
        const panel = el.closest('.analysis-panel')
        panel.scrollTop = 0
        const grade = el.getBoundingClientRect()
        const bounds = panel.getBoundingClientRect()
        return grade.top >= bounds.top && grade.bottom <= Math.min(bounds.bottom, innerHeight)
      }), `The grade is visible without scrolling the report at ${width}px`)
    }
    assert.ok(await recovery.evaluate((el) => el.clientWidth >= el.parentElement.clientWidth - 2),
      `Recovery should span the findings grid at ${width}px`)
    const touchLayout = width <= 768
    const controlPositions = () => toolbar.evaluate((row) => {
      const bounds = row.getBoundingClientRect()
      return [...row.querySelectorAll(':scope > button')].map((control) => {
        const rect = control.getBoundingClientRect()
        return { top: Math.round(rect.top - bounds.top), left: rect.left - bounds.left, width: rect.width, height: rect.height }
      })
    })
    const closedPositions = await controlPositions()
    assert.equal(closedPositions.length, 3)
    assert.ok(closedPositions.every(({ top, width, height }) =>
      top === closedPositions[0].top && width >= 44 && (touchLayout ? height >= 44 : height >= 32 && height < 44)),
    `All three report actions fit one compact row at ${width}px`)
    const reportHeader = report.locator('.analysis-header')
    const viewMap = report.getByRole('button', { name: 'View map' })
    await report.evaluate((panel) => { panel.scrollTop = panel.scrollHeight })
    const headerBox = await reportHeader.boundingBox()
    const closeBox = await viewMap.boundingBox()
    assert.ok(headerBox && closeBox && closeBox.width >= 44 &&
      (touchLayout ? headerBox.height <= 45 && closeBox.height >= 44 : headerBox.height <= 33 && closeBox.height >= 32),
    `The sticky report header stays compact and View map remains reachable at ${width}px`)
    for (const selector of ['.map-score-location', '.analysis-score-disclosure', '.analysis-error-banner-btn', '.analysis-card-retry']) {
      for (const action of await page.locator(selector).all()) {
        if (!await action.isVisible()) continue
        const rect = await action.boundingBox()
        assert.ok(rect && rect.width >= 44 && rect.height >= 44, `${selector} must be at least 44x44 at ${width}px`)
      }
    }
    for (const trigger of [exportGroup, moreGroup]) {
      await report.evaluate((panel) => { panel.scrollTop = panel.scrollHeight })
      const label = await trigger.innerText()
      const optionsId = await trigger.getAttribute('aria-controls')
      const options = toolbar.locator(`#${optionsId}`)
      await trigger.press('Enter')
      await page.waitForFunction((id) => {
        const open = document.getElementById(id)
        const panel = open?.closest('.analysis-panel')
        if (!panel || open.hidden) return false
        const header = panel.querySelector('.analysis-header').getBoundingClientRect()
        const bottom = Math.min(panel.getBoundingClientRect().bottom, innerHeight)
        return [open.previousElementSibling, ...open.querySelectorAll('button')].every((action) => {
          const bounds = action.getBoundingClientRect()
          return bounds.top >= header.bottom && bounds.bottom <= bottom
        })
      }, optionsId, { timeout: 5000 })
      assert.equal(await trigger.evaluate((el) => el === document.activeElement), true, `${label} keeps focus on the trigger`)
      assert.deepEqual(await controlPositions(), closedPositions, `${label} does not move the toolbar buttons`)
      for (const action of await options.getByRole('button').all()) {
        const bounds = await action.boundingBox()
        assert.ok(bounds && bounds.width >= 44 && (touchLayout ? bounds.height >= 44 : bounds.height >= 32 && bounds.height < 44),
          `${label} uses the appropriate target size at ${width}px`)
      }
      await trigger.press('Enter')
      await options.waitFor({ state: 'hidden' })
    }
    const last = report.locator('.analysis-content button:visible').last()
    await last.scrollIntoViewIfNeeded()
    assert.ok(await last.isVisible(), `Report's last action reachable at ${width}px`)
    if (artifacts && (width === 390 || width === 1280)) {
      await page.locator('.analysis-panel').evaluate((panel) => { panel.scrollTop = 0 })
      await page.screenshot({ path: join(artifacts, `gps-report-${width}.png`) })
      await recovery.screenshot({ path: join(artifacts, `report-recovery-${width}.png`) })
    }
  }

  await page.setViewportSize({ width: 320, height: 568 })
  assert.ok(await recovery.evaluate((el) => {
    const root = document.documentElement
    const previous = root.style.fontSize
    try {
      root.style.fontSize = '200%'
      return [el, ...el.children].every((node) => node.scrollWidth <= node.clientWidth)
    } finally {
      root.style.fontSize = previous
    }
  }), 'Recovery copy must fit at 200% text size in a 320px viewport')
  assert.ok(await report.locator('.analysis-card.unavailable .analysis-detail strong').evaluateAll((titles) => {
    const root = document.documentElement
    const previous = root.style.fontSize
    const allReadable = () => titles.length > 0 && titles.every((title) =>
      title.clientWidth > 0 && title.scrollWidth <= title.clientWidth && title.scrollHeight <= title.clientHeight)
    try {
      if (!allReadable()) return false
      root.style.fontSize = '200%'
      return allReadable()
    } finally {
      root.style.fontSize = previous
    }
  }), 'Unavailable-check titles should fit at 320px at default and doubled text sizes')

  await page.setViewportSize({ width: 390, height: 844 })
  const superfundRequestsBeforeRetry = superfundRequests
  superfundAvailable = true
  await retryAll.focus()
  await page.keyboard.press('Enter')
  await unavailable.waitFor({ state: 'detached' })
  await progress.filter({ hasText: 'All 12 checks finished.' }).waitFor()
  await score.waitFor()
  assert.equal(await progress.evaluate((el) => el === document.activeElement), true, 'Focus stays on the progress after a full retry')
  assert.equal(zooms.at(-1), 16, 'A report retry does not override the mobile map zoom')
  assert.ok(superfundRequests > superfundRequestsBeforeRetry, 'Running all checks again must retry the failed provider')
  assert.equal(await unavailable.count(), 0)

  await costcoDisclosure.press('Enter')
  const detailRetry = breakdown.getByRole('button', { name: 'Retry Costco search' })
  await detailRetry.waitFor()
  await checkTouchTarget(detailRetry, 'Costco detail retry')
  costcoAvailable = true
  await detailRetry.press('Enter')
  await breakdown.getByText(/No Costco found within/).waitFor()
  assert.equal(await breakdown.locator('[data-dialog-focus]').evaluate((el) => el === document.activeElement), true)
  await page.keyboard.press('Escape')
  assert.equal(await progress.evaluate((el) => el === document.activeElement), true, 'Closing the retried details restores focus to the report')

  const save = page.getByRole('button', { name: 'Save report for comparison' })
  await save.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.querySelector('.analysis-save-btn:enabled'), null, { timeout: 90000 })
  await save.click()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('lr_saved_analyses'))[0])
  assert.equal(saved.gps.lat, fix.latitude)
  assert.equal(saved.gps.lng, fix.longitude)

  const downloadPromise = page.waitForEvent('download')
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

  const noiseFailureLink = new URL(shareLink)
  noiseFailureLink.searchParams.set('lat', String(fix.latitude + 0.01))
  const noisePage = await context.newPage()
  noisePage.on('pageerror', (error) => errors.push(error.stack ?? error.message))
  noiseUnavailable = true
  await noisePage.goto(noiseFailureLink.href)
  await noisePage.getByRole('button', { name: /^Checks without data/ }).press('Enter')
  const noiseRecovery = noisePage.locator('.analysis-error-banner')
  const reloadPage = noiseRecovery.getByRole('button', { name: 'Reload page', exact: true })
  await reloadPage.waitFor()
  assert.match(await noiseRecovery.getByRole('alert').innerText(), /Airport noise data didn’t load/)
  noiseUnavailable = false
  await Promise.all([noisePage.waitForEvent('framenavigated', { predicate: (frame) => frame === noisePage.mainFrame() }), reloadPage.click()])
  await noisePage.locator('.analysis-report-progress').filter({ hasText: 'All 12 checks finished.' }).waitFor()
  assert.equal(await reloadPage.count(), 0, 'A successful airport noise retry should remove the reload action')
  await noisePage.close()

  const desktopPage = await context.newPage()
  await desktopPage.setViewportSize({ width: 1280, height: 800 })
  const desktopFit = desktopPage.waitForEvent('console', {
    predicate: (message) => message.text().includes('[LR:analysis] fit analysis pins; zoom '),
    timeout: 90000,
  })
  await desktopPage.goto(shareLink)
  assert.match((await desktopFit).text(), /fit analysis pins; zoom 13 → \d+/,
    'Desktop keeps its original fit-to-findings behavior')
  await desktopPage.getByRole('button', { name: 'Layers', exact: true }).click()
  await desktopPage.getByRole('heading', { name: 'Map Layers', exact: true }).waitFor()
  await desktopPage.close()

  await page.goto(shareLink)
  await page.locator('.analysis-location-context').waitFor({ state: 'visible' })
  for (const key of ['address', 'lat', 'lng', 'accuracy', 'capturedAt', 'locationLabel']) {
    assert.equal(new URL(page.url()).searchParams.has(key), false)
  }

  await page.getByRole('button', { name: 'View map' }).click()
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

  await page.getByRole('button', { name: 'View map' }).click()
  await context.setGeolocation({ latitude: 47.62, longitude: -122.34, accuracy: 500 })
  await page.getByRole('button', { name: 'Score my location', exact: true }).click()
  await page.locator('.analysis-location-context').filter({ hasText: 'accuracy radius 500 m' }).waitFor()
  assert.equal(await page.evaluate(() => history.state.usr.landReconGps.lat), 47.62)
  await page.getByRole('button', { name: 'View map' }).click()
  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await context.clearPermissions()
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
      getCurrentPosition: (_success, failure) => failure({ code: 1 }),
    } })
  })
  await page.getByRole('button', { name: 'Score my location', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: 'blocked' }).waitFor()

  const query = '350 5th Ave, New York, NY 10118'
  await addressInput.fill(query)
  await addressInput.press('Enter')
  await page.getByRole('alert').filter({ hasText: 'could not confirm this address' }).waitFor()
  const geocodesBeforeSelection = requests.filter((url) => url.includes('/geocode/')).length
  assert.ok(geocodesBeforeSelection > 0)
  assert.equal(await page.locator('.location-pin').count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Open report' }).count(), 0)
  await page.getByRole('button', { name: 'Edit address' }).click()
  const mapInput = page.getByRole('combobox', { name: 'Analyze a different address' })
  assert.equal(await mapInput.inputValue(), query)
  await mapInput.fill('350 5th Ave')
  await page.getByRole('option').first().waitFor()
  await mapInput.press('ArrowDown')
  assert.equal(await mapInput.getAttribute('aria-activedescendant'), await page.getByRole('option').first().getAttribute('id'))
  await mapInput.press('Enter')
  const reportDialog = page.getByRole('dialog', { name: 'Recon Report' })
  await reportDialog.locator('.analysis-location-context').getByText('350 5th Avenue, New York, NY 10118').waitFor()
  assert.equal(requests.filter((url) => url.includes('/geocode/')).length, geocodesBeforeSelection, 'Selected suggestions reuse their point, without another geocode')
  assert.equal(await page.evaluate(() => history.state.usr.landReconAddressMatch.lat), avenue.position.lat)
  assert.equal(await page.locator('.layer-panel').evaluate((el) => el.inert), true)
  await page.waitForFunction(() => document.activeElement?.matches('.analysis-close'))
  assert.equal(await page.locator('.map-background').evaluate((el) => el.inert), true)
  await reportDialog.getByRole('button', { name: 'View map' }).click()
  const reportTrigger = page.getByRole('button', { name: 'Open report' })
  await reportTrigger.waitFor()
  assert.equal(await page.locator('.analysis-panel').evaluate((el) => el.inert), true)
  await reportTrigger.focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.activeElement?.matches('.analysis-close'))
  assert.equal(await page.locator('.map-background').evaluate((el) => el.inert), true)
  await page.keyboard.press('Shift+Tab')
  assert.equal(await reportDialog.evaluate((el) => el.contains(document.activeElement)), true)
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.activeElement?.matches('.analysis-toggle-btn'))
  assert.deepEqual(errors, [], 'No uncaught browser errors')
  console.log('Location report browser checks passed: GPS, address and report recovery, keyboard focus, phone layouts, PDF, and sharing.')
} finally {
  await browser.close()
}
