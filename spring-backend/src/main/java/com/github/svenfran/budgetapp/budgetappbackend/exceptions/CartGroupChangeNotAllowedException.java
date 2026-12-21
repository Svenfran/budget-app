package com.github.svenfran.budgetapp.budgetappbackend.exceptions;

/** Ein Update darf die Gruppe eines Einkaufs nicht ändern (DIV-48). */
public class CartGroupChangeNotAllowedException extends Exception {
    public CartGroupChangeNotAllowedException(String message) {
        super(message);
    }
}
