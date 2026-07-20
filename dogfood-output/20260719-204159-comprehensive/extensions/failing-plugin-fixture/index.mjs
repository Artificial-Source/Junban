export default class DogfoodFailurePlugin {
  async onLoad() {
    this.app.commands.register({ id: "must-be-cleaned", name: "Must be cleaned", callback: () => {} });
    throw new Error("intentional dogfood activation failure");
  }

  async onUnload() {}
}
