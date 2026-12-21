package com.github.svenfran.budgetapp.budgetappbackend.service.mapper;

import com.github.svenfran.budgetapp.budgetappbackend.dto.CartDto;
import com.github.svenfran.budgetapp.budgetappbackend.entity.*;
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils;
import org.springframework.stereotype.Service;

@Service
public class CartDtoMapper {

    /**
     * Baut den zu speichernden Einkauf für {@code CartService.addCart}/{@code updateCart}. {@code group} ist beim Anlegen
     * die geprüfte Gruppe aus dem DTO, beim Ändern immer die Gruppe des gespeicherten Einkaufs (DIV-48);
     * {@code category} ist gegen diese Gruppe geprüft (DIV-49). {@code isDeleted = false} ist richtig, weil auf beiden Wegen
     * nur ein aktuelles Mitglied für sich selbst speichert (Mitglieds- und Eigentümerprüfung im {@code CartService});
     * Einkäufe ehemaliger Mitglieder markiert {@code GroupService.setIsDeletedForCart}.
     */
    public Cart cartDtoToEntity(CartDto dto, Category category, User user, Group group) {
        var cart = new Cart();
        cart.setId(dto.getId());
        cart.setTitle(dto.getTitle());
        cart.setDescription(dto.getDescription());
        cart.setAmount(dto.getAmount());
        cart.setDeleted(false);
        cart.setDatePurchased(dto.getDatePurchased() != null ? DateUtils.toDate(dto.getDatePurchased()) : null);
        cart.setGroup(group);
        cart.setCategory(category);
        cart.setUser(user);
        return cart;
    }
}
