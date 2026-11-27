import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';

import { IonicModule } from '@ionic/angular';

import { AuthPageRoutingModule } from './auth-routing.module';

import { AuthPage } from './auth.page';
import { TranslateModule } from '@ngx-translate/core';
import { PasswordResetModalComponent } from './password-reset-modal/password-reset-modal.component';

@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    IonicModule,
    ReactiveFormsModule,
    AuthPageRoutingModule,
    TranslateModule
  ],
  declarations: [AuthPage, PasswordResetModalComponent]
})
export class AuthPageModule {}
