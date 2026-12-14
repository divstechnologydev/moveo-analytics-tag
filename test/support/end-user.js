// What an End User does on the test pages, and how to find it among the events the Tag sent.

/** The End User clicks the page's button `times` times in quick succession; each click is one tracked event. */
const clickButton = (page, times) =>
  page.evaluate((times) => {
    const button = document.getElementById("count");
    for (let i = 0; i < times; i++) button.click();
  }, times);

const clicksIn = (events) => events.filter((event) => event.prop.eA === "click");

module.exports = { clickButton, clicksIn };
