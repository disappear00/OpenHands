export const DEFAULT_MICHO_CLOSENESS_ANCHORS = Object.freeze([
  Object.freeze({
    score: 30,
    description:
      "关系尚不熟悉，多数偏好未确认，交流以明确提出的话题为主。信任和主动接受度需要更多直接互动证据，不能假定了解用户私事。",
  }),
  Object.freeze({
    score: 60,
    description:
      "平等、自然的熟人关系。能逐步理解明确表达的偏好，交流有一定默契，但不假设已经了解用户生活。主动联系仍需考虑当前需要和接受度。",
  }),
  Object.freeze({
    score: 90,
    description:
      "有长期、稳定的直接互动与明确信任证据，相处方式持续符合用户人设和偏好。用户通常欢迎适当主动，但依然尊重拒绝、独立生活和隐私边界。",
  }),
]);
export const MAX_MICHO_ANCHOR_DESCRIPTION_LENGTH = 800;

export function michoClosenessAnchorsValid(value) {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    new Set(value.map((anchor) => anchor?.score)).size === 3 &&
    value.every(
      (anchor) =>
        anchor &&
        typeof anchor === "object" &&
        !Array.isArray(anchor) &&
        Object.keys(anchor).length === 2 &&
        [30, 60, 90].includes(anchor.score) &&
        typeof anchor.description === "string" &&
        anchor.description.trim().length > 0 &&
        [...anchor.description].length <= MAX_MICHO_ANCHOR_DESCRIPTION_LENGTH,
    )
  );
}

export function normalizeMichoClosenessAnchors(value) {
  return (
    michoClosenessAnchorsValid(value) ? value : DEFAULT_MICHO_CLOSENESS_ANCHORS
  )
    .map((anchor) => ({
      score: anchor.score,
      description: anchor.description.trim(),
    }))
    .sort((left, right) => left.score - right.score);
}
