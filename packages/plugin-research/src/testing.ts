// @polvo/plugin-research/testing: fake outside services, so the plugin runs offline in tests.
export {
  createFakeChat,
  createFakeDeepapi,
  createFakeReader,
  createFakeWeb,
  fakeClients,
  fencedData,
  newsXml,
  rssXml,
  scriptedResearchModel,
  type ChatAnswer,
  type FakeChat,
  type FakeClientsOptions,
  type FakeDeepapi,
  type FakeReader,
  type FakeWeb,
  type WebAnswer,
} from "./clients/fake.js";
