import { Controller } from '@hotwired/stimulus';

export default class extends Controller {
    static targets = ['name', 'output'];
    static values = { greeting: { type: String, default: 'Bonjour' }, maxLength: Number };
    static classes = ['loading'];
    static outlets = ['admin--user-list'];

    connect() {
        this.element.classList.remove(this.loadingClass);
    }

    greet() {
        this.outputTarget.textContent = `${this.greetingValue} ${this.nameTarget.value}`;
    }

    // Méthode fléchée : clear() { … }
    clear = () => {
        this.nameTarget.value = '';
    };

    nameTargetConnected() {}

    get count() {
        return this.nameTargets.length;
    }

    #hidden() {}
}
