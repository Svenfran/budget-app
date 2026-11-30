import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { ScrollingModule } from '@angular/cdk/scrolling';

import { IonicModule } from '@ionic/angular';

import { CartlistPageRoutingModule } from './cartlist-routing.module';

import { CartlistPage } from './cartlist.page';
import { ScientificCurrencyPipe } from 'src/app/pipe/scientific.pipe';
import { TranslateModule } from '@ngx-translate/core';
import { ExportDialogComponent } from './export-dialog/export-dialog.component';
import { FilterSheetComponent } from './filter-sheet/filter-sheet.component';
import { SettlementSheetComponent } from './settlement-sheet/settlement-sheet.component';
import { EmptyStateComponent } from 'src/app/components/empty-state/empty-state.component';

@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    IonicModule,
    CartlistPageRoutingModule,
    ScrollingModule,
    TranslateModule,
    ScientificCurrencyPipe,
    EmptyStateComponent
  ],
  declarations: [CartlistPage, ExportDialogComponent, FilterSheetComponent, SettlementSheetComponent]
})
export class CartlistPageModule {}
