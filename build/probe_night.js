const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  await page.goto('http://localhost:8811/valleybound.html');
  await page.waitForFunction(() =>
    document.getElementById('veil').classList.contains('gone'), null, { timeout: 45000 });
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('#vb-hud button, #vb-hud .begin')];
    const begin = btns.find((b) => /begin/i.test(b.textContent || ''));
    if (begin) begin.click();
  });
  await page.waitForTimeout(3000);
  // midnight
  await page.evaluate(() => { window.__game.clock.timeOfDay = 0.0; });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: '/home/z/my-project/re/shots/v4/v4-10-night-fixed.png' });
  // sunset
  await page.evaluate(() => { window.__game.clock.timeOfDay = 0.72; });
  await page.waitForTimeout(800);
  await page.screenshot({ path: '/home/z/my-project/re/shots/v4/v4-11-sunset.png' });
  console.log('night + sunset shots saved');
  await browser.close();
})();
